//! Document projections for the main process. Keep one node per JSON Pointer,
//! not one value per occurrence. Array elements share the same wildcard node.
#![forbid(unsafe_code)]

use serde::de::{DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value, json};
use std::{collections::HashMap, fmt};

#[derive(Default)]
struct Node {
    pointer: String,
    key: String,
    types: Vec<&'static str>,
    order: f64,
    children: Vec<usize>,
    by_key: HashMap<String, usize>,
    doc: Value,
    seen_in: usize,
}

impl Node {
    fn observe(&mut self, ty: &'static str) {
        if !self.types.contains(&ty) {
            self.types.push(ty);
        }
    }

    fn synthetic(&self) -> bool {
        self.types.is_empty() && self.doc.is_null()
    }

    fn orphan(&self) -> bool {
        self.types.is_empty() && !self.doc.is_null() && self.doc["doc_only"] != true
    }

    fn inferred(&self) -> &str {
        if let Some(ty) = self.doc["type"].as_str() {
            return ty;
        }
        if self.types.is_empty() {
            return if self.by_key.contains_key("*") {
                "array"
            } else if !self.children.is_empty() {
                "object"
            } else {
                "unknown"
            };
        }
        let mut types =
            self.types.iter().copied().filter(|ty| {
                *ty != "null" && !(*ty == "integer" && self.types.contains(&"number"))
            });
        let first = types.next().unwrap_or("null");
        if types.next().is_some() {
            "unknown"
        } else {
            first
        }
    }
}

struct Model {
    nodes: Vec<Node>,
    object_id: usize,
    replay: bool,
}

impl Model {
    fn new() -> Self {
        Self {
            nodes: vec![Node::default()],
            object_id: 0,
            replay: false,
        }
    }

    fn child(&mut self, parent: usize, key: &str) -> usize {
        if let Some(index) = self.nodes[parent].by_key.get(key) {
            return *index;
        }
        let index = self.nodes.len();
        let token = key.replace('~', "~0").replace('/', "~1");
        let pointer = format!("{}/{token}", self.nodes[parent].pointer);
        self.nodes.push(Node {
            pointer,
            key: key.to_owned(),
            order: (index - 1) as f64,
            ..Node::default()
        });
        let node = &mut self.nodes[parent];
        node.children.push(index);
        node.by_key.insert(key.to_owned(), index);
        index
    }
}

// Object occurrences have distinct ids even when their fields share a wildcard
// node. Duplicate names within one object follow JSON.parse's last-value rule.
struct Scan<'a> {
    model: &'a mut Model,
    index: usize,
    item: bool,
}

impl<'de> DeserializeSeed<'de> for Scan<'_> {
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(mut self, de: D) -> Result<(), D::Error> {
        if self.item {
            self.index = self.model.child(self.index, "*");
        }
        de.deserialize_any(self)
    }
}

impl Scan<'_> {
    fn observe(&mut self, ty: &'static str) {
        self.model.nodes[self.index].observe(ty);
    }
}

fn template(text: &str) -> bool {
    // JS /\{\{[^{}]+\}\}/, including newlines and nested opening braces.
    text.match_indices("}}").any(|(end, _)| {
        let prefix = &text[..end];
        prefix
            .rfind(['{', '}'])
            .is_some_and(|i| i > 0 && i + 1 < end && prefix[..=i].ends_with("{{"))
    })
}

fn array_index(key: &str) -> Option<u32> {
    if !key.as_bytes().first()?.is_ascii_digit() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    key.parse().ok().filter(|n| *n != u32::MAX)
}

impl<'de> Visitor<'de> for Scan<'_> {
    type Value = ();

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a JSON value")
    }

    fn visit_unit<E>(mut self) -> Result<(), E> {
        self.observe("null");
        Ok(())
    }

    fn visit_bool<E>(mut self, _: bool) -> Result<(), E> {
        self.observe("boolean");
        Ok(())
    }

    fn visit_i64<E>(mut self, _: i64) -> Result<(), E> {
        self.observe("integer");
        Ok(())
    }

    fn visit_u64<E>(mut self, _: u64) -> Result<(), E> {
        self.observe("integer");
        Ok(())
    }

    fn visit_f64<E>(mut self, number: f64) -> Result<(), E> {
        self.observe(if number.fract() == 0.0 {
            "integer"
        } else {
            "number"
        });
        Ok(())
    }

    fn visit_str<E>(mut self, text: &str) -> Result<(), E> {
        self.observe(if template(text) { "unknown" } else { "string" });
        Ok(())
    }

    fn visit_seq<A: SeqAccess<'de>>(mut self, mut seq: A) -> Result<(), A::Error> {
        self.observe("array");
        // The seed runs only when there is an item. [] must not add a wildcard.
        while seq
            .next_element_seed(Scan {
                model: self.model,
                index: self.index,
                item: true,
            })?
            .is_some()
        {}
        Ok(())
    }

    fn visit_map<A: MapAccess<'de>>(mut self, mut map: A) -> Result<(), A::Error> {
        self.observe("object");
        self.model.object_id += 1;
        let id = self.model.object_id;
        let mut last = None;
        while let Some(key) = map.next_key::<String>()? {
            let order = array_index(&key).unwrap_or(u32::MAX);
            let index = self.model.child(self.index, &key);
            if last.is_some_and(|prev| order < prev) || self.model.nodes[index].seen_in == id {
                self.model.replay = true;
            }
            last = Some(order);
            self.model.nodes[index].seen_in = id;
            map.next_value_seed(Scan {
                model: self.model,
                index,
                item: false,
            })?;
        }
        Ok(())
    }
}

// Only duplicate keys or out-of-order integer keys require materialising values.
fn js_order(value: &mut Value) {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<_> = std::mem::take(map).into_iter().collect();
            entries.sort_by_key(|(key, _)| array_index(key).unwrap_or(u32::MAX));
            for (key, mut child) in entries {
                js_order(&mut child);
                map.insert(key, child);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(js_order),
        _ => {}
    }
}

fn scan(raw: &str) -> Option<Model> {
    let mut model = Model::new();
    let mut de = serde_json::Deserializer::from_str(raw);
    Scan {
        model: &mut model,
        index: 0,
        item: false,
    }
    .deserialize(&mut de)
    .ok()?;
    de.end().ok()?;
    if model.replay {
        model = Model::new();
        let mut value = serde_json::from_str(raw).ok()?;
        js_order(&mut value);
        Scan {
            model: &mut model,
            index: 0,
            item: false,
        }
        .deserialize(value)
        .ok()?;
    }
    Some(model)
}

fn valid_doc(doc: &Value) -> bool {
    doc.get("type").is_none_or(|ty| {
        matches!(
            ty.as_str(),
            Some(
                "integer"
                    | "number"
                    | "boolean"
                    | "string"
                    | "null"
                    | "array"
                    | "object"
                    | "unknown"
            )
        )
    }) && doc.get("order").is_none_or(Value::is_number)
        && doc.get("description").is_none_or(Value::is_string)
        && doc.get("required").is_none_or(Value::is_boolean)
        && doc.get("doc_only").is_none_or(Value::is_boolean)
}

impl Model {
    fn attach(&mut self, docs: Vec<Value>) -> Option<()> {
        let mut order = self.nodes.len() - 1;
        let mut array_docs = false;
        let mut object_docs = false;
        for doc in docs {
            if !valid_doc(&doc) {
                return None;
            }
            let pointer = doc.get("pointer")?.as_str()?;
            if pointer.is_empty() {
                if self.nodes[0].doc.is_null() {
                    self.nodes[0].doc = doc;
                }
                continue;
            }
            let parts = pointer.strip_prefix('/')?.split('/');
            if pointer.matches('/').count() > 100 {
                return None;
            }
            if pointer == "/*" || pointer.starts_with("/*/") {
                array_docs = true;
            } else {
                object_docs = true;
            }

            // buildFieldModel gives each missing leaf an order before adding
            // its missing parents, even though the tree is built top down.
            let mut index = 0;
            let leaf_order = order;
            let mut missing = false;
            for part in parts {
                let key = part.replace("~1", "/").replace("~0", "~");
                let before = self.nodes.len();
                index = self.child(index, &key);
                if index == before {
                    missing = true;
                    order += 1;
                    self.nodes[index].order = order as f64;
                }
            }
            let node = &mut self.nodes[index];
            if node.pointer != pointer {
                return None;
            }
            if missing {
                node.order = leaf_order as f64;
            }
            node.doc = doc;
        }
        if array_docs && !object_docs {
            self.nodes[0].types = vec!["array"];
        }
        for node in &mut self.nodes {
            if let Some(order) = node.doc["order"].as_f64() {
                // The JS sort comparator treats -0 and +0 as the same rank.
                node.order = if order == 0.0 { 0.0 } else { order };
            }
        }
        for i in 0..self.nodes.len() {
            let mut children = std::mem::take(&mut self.nodes[i].children);
            children.sort_by(|a, b| self.nodes[*a].order.total_cmp(&self.nodes[*b].order));
            self.nodes[i].children = children;
        }
        Some(())
    }

    fn rows(&self) -> Value {
        // An orphan only survives if it connects an exported child to the root.
        let mut selected = vec![false; self.nodes.len()];
        for (index, node) in self.nodes.iter().enumerate().rev() {
            selected[index] = !node.orphan() || node.children.iter().any(|child| selected[*child]);
        }
        let mut rows = Vec::new();
        let mut stack: Vec<_> = self.nodes[0].children.iter().rev().collect();
        while let Some(&index) = stack.pop() {
            if !selected[index] {
                continue;
            }
            let node = &self.nodes[index];
            rows.push(json!([node.pointer, node.inferred(), node.synthetic()]));
            stack.extend(node.children.iter().rev());
        }
        json!({ "rows": rows })
    }

    fn object_schema(&self, children: &[&Node]) -> Value {
        let mut properties = Map::new();
        let mut required = Vec::new();
        for child in children {
            properties.insert(child.key.clone(), self.schema(child));
            if child.doc["required"] == true {
                required.push(&child.key);
            }
        }
        let mut result = json!({"type":"object"});
        if !properties.is_empty() {
            result["properties"] = Value::Object(properties);
        }
        if !required.is_empty() {
            result["required"] = json!(required);
        }
        result
    }

    fn schema(&self, node: &Node) -> Value {
        let children: Vec<_> = node
            .children
            .iter()
            .map(|i| &self.nodes[*i])
            .filter(|child| child.key != "*" && !child.orphan())
            .collect();
        let item = node.by_key.get("*").map(|i| &self.nodes[*i]);
        let array = || {
            let items = item
                .filter(|child| !child.orphan())
                .map(|child| self.schema(child))
                .unwrap_or_else(|| json!({}));
            json!({"type":"array","items":items})
        };
        let inferred = [node.inferred()];
        let types = if node.types.is_empty() {
            &inferred[..]
        } else {
            node.types.as_slice()
        };
        let nullable = types.contains(&"null");
        let mut schema = match node.doc["type"].as_str() {
            Some("object") => self.object_schema(&children),
            Some("array") => array(),
            Some(ty) => scalar(ty),
            None if types.contains(&"unknown") => json!({}),
            None => {
                let mut variants = Vec::new();
                if types.contains(&"object") || !children.is_empty() {
                    variants.push(self.object_schema(&children));
                }
                if types.contains(&"array") || item.is_some() {
                    variants.push(array());
                }
                for ty in types {
                    if !matches!(*ty, "array" | "object" | "null")
                        && !(*ty == "integer" && types.contains(&"number"))
                    {
                        variants.push(scalar(ty));
                    }
                }
                match variants.len() {
                    0 => json!({}),
                    1 => variants.remove(0),
                    _ => json!({"anyOf":variants}),
                }
            }
        };
        if nullable {
            schema["nullable"] = Value::Bool(true);
        }
        add_rules(&mut schema, &node.doc);
        schema
    }
}

fn scalar(ty: &str) -> Value {
    match ty {
        "null" => json!({"nullable":true}),
        "unknown" => json!({}),
        _ => json!({"type":ty}),
    }
}

// Match rulesToSchema, including the distinction between absent, null and false.
fn add_rules(schema: &mut Value, doc: &Value) {
    let mut metadata = Map::new();
    for key in [
        "required",
        "nullable",
        "description",
        "enum",
        "enum_descriptions",
        "default",
        "example",
    ] {
        if let Some(value) = doc.get(key) {
            metadata.insert(key.to_owned(), value.clone());
        }
    }
    if let Some(description) = doc["description"]
        .as_str()
        .filter(|s| !s.trim_matches(js_space).is_empty())
    {
        schema["description"] = json!(description);
    }
    schema["x-kindra-rules"] = Value::Object(metadata);
    for key in [
        "description",
        "nullable",
        "enum",
        "enum_descriptions",
        "default",
        "example",
    ] {
        if let Some(value) = doc.get(key) {
            match key {
                "enum" if !value.is_array() => {}
                "enum_descriptions" => {
                    // Historical copies can contain non-array metadata.
                    let include = match value {
                        Value::Null => false,
                        Value::Bool(b) => *b,
                        Value::Number(n) => n.as_f64() != Some(0.0),
                        Value::String(s) => !s.is_empty(),
                        Value::Array(_) | Value::Object(_) => true,
                    };
                    if include {
                        schema["x-enum-descriptions"] = value.clone();
                    }
                }
                _ => schema[key] = value.clone(),
            }
        }
    }
}

fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn project(raw: &str, docs_json: &str, schema: bool) -> Option<Value> {
    if !raw
        .trim_start_matches([' ', '\t', '\r', '\n'])
        .starts_with(['{', '['])
    {
        return None;
    }
    let docs = serde_json::from_str::<Vec<Value>>(docs_json).ok()?;
    let mut model = scan(raw)?;
    model.attach(docs)?;
    if schema {
        if model.nodes.iter().any(|node| node.key == "__proto__") {
            return None;
        }
        let has_fields = model.nodes.iter().skip(1).any(|node| !node.orphan());
        Some(json!({"schema":model.schema(&model.nodes[0]),"hasFields":has_fields}))
    } else {
        Some(model.rows())
    }
}

pub fn project_document_fields(
    raw: String,
    docs_json: String,
    schema: bool,
) -> Result<Value, String> {
    // {} signals that the host must use its JS decoder, never a partial result.
    Ok(project(&raw, &docs_json, schema).unwrap_or_else(|| json!({})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_zero_order_and_legacy_enum() -> Result<(), &'static str> {
        let docs = r#"[{"pointer":"/b","order":-0,"enum_descriptions":"n/a"}]"#;
        let raw = r#"{"a":1,"b":2}"#;
        let rows = project(raw, docs, false).ok_or("rows")?;
        assert_eq!(rows["rows"][0][0], "/a");
        let result = project(raw, docs, true).ok_or("schema")?;
        assert_eq!(
            result["schema"]["properties"]["b"]["x-enum-descriptions"],
            "n/a"
        );
        Ok(())
    }

    #[test]
    fn wildcard_types_and_required() -> Result<(), &'static str> {
        let raw = r#"[{"a/b":1},{"a/b":1.5},{"a/b":null}]"#;
        let docs = r#"[{"pointer":"/*/a~1b","required":true}]"#;
        let result = project(raw, docs, true).ok_or("schema")?;
        let items = &result["schema"]["items"];
        assert_eq!(items["required"], json!(["a/b"]));
        assert_eq!(items["properties"]["a/b"]["type"], "number");
        assert_eq!(items["properties"]["a/b"]["nullable"], true);
        Ok(())
    }

    #[test]
    fn templates_and_empty_arrays() -> Result<(), &'static str> {
        let rows = project(r#"{"x":"{{a}}","a":[],"b":"{{}}"}"#, "[]", false).ok_or("rows")?;
        assert_eq!(
            rows["rows"],
            json!([
                ["/x", "unknown", false],
                ["/a", "array", false],
                ["/b", "string", false]
            ])
        );
        assert!(project("[] {}", "[]", false).is_none());
        Ok(())
    }

    #[test]
    fn array_indices_and_last_key_win() -> Result<(), &'static str> {
        let rows = project(r#"{"b":1,"2":true,"1":null,"b":[]}"#, "[]", false).ok_or("rows")?;
        assert_eq!(
            rows["rows"],
            json!([
                ["/1", "null", false],
                ["/2", "boolean", false],
                ["/b", "array", false]
            ])
        );
        Ok(())
    }
}
