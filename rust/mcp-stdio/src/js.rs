//! Keep tool payloads as validated JSON. The desktop already uses JSON.stringify,
//! including JS number formatting, property order and escapes for lone surrogates.
use crate::port::project_tool;
use serde_json::{Value, json, value::RawValue};
use std::collections::HashMap;

pub type Object<'a> = HashMap<String, &'a RawValue>;

// Same wire representation as rust-anything. Used only when a client sends a
// string in place of an arguments object. JS spreads such strings by code unit.
pub fn utf16_string(units: &[u16]) -> Value {
    match String::from_utf16(units) {
        Ok(text) => Value::String(text),
        Err(_) => json!({"$utf16":units}),
    }
}

pub fn arguments(name: &str, raw: &str, settings: &Value) -> Result<Box<RawValue>, String> {
    let mut text;
    if raw.starts_with('{') {
        // Only missing top-level fields are eligible. Pass the original nested
        // values through unchanged, including bodies deeper than a Value tree.
        let fields: Object = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        let additions = project_tool(name.into(), json!({}), settings.clone(), false)?;
        text = raw[..raw.len() - 1].to_owned();
        let mut comma = !fields.is_empty();
        if let Some(entries) = additions.as_object() {
            for (key, value) in entries {
                if !fields.contains_key(key) {
                    if comma {
                        text.push(',');
                    }
                    comma = true;
                    text.push_str(&format!("{}:{value}", json!(key)));
                }
            }
        }
        text.push('}');
    } else {
        let input: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        let string = input.is_string();
        let args = project_tool(name.into(), input, settings.clone(), false)?;
        if string {
            let mut parts = Vec::new();
            for (key, value) in args.as_object().into_iter().flatten() {
                let item = match value["$utf16"][0].as_u64() {
                    Some(unit) => format!("\"\\u{unit:04x}\""),
                    None => value.to_string(),
                };
                parts.push(format!("{}:{item}", json!(key)));
            }
            text = format!("{{{}}}", parts.join(","));
        } else {
            text = args.to_string();
        }
    }
    RawValue::from_string(text).map_err(|e| e.to_string())
}

// Add two-space indentation to a validated result without decoding its strings.
// Escaped quotes, commas and braces in API descriptions are literal content.
pub fn pretty(value: &RawValue) -> String {
    let raw = value.get();
    let mut text = String::with_capacity(raw.len());
    let (mut quoted, mut escape) = (false, false);
    let mut last = ' ';
    let mut depth = 0usize;
    let newline = |text: &mut String, depth| {
        text.push('\n');
        text.extend(std::iter::repeat_n(' ', depth * 2));
    };
    for c in raw.chars() {
        if quoted {
            text.push(c);
            if escape {
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                quoted = false;
            }
            continue;
        }
        if c.is_ascii_whitespace() {
            continue;
        }
        let opening = matches!(last, '[' | '{');
        if matches!(c, ']' | '}') {
            depth -= 1;
            if !opening {
                newline(&mut text, depth);
            }
        } else if opening || last == ',' {
            newline(&mut text, depth);
        }
        text.push(c);
        match c {
            '"' => quoted = true,
            '{' | '[' => depth += 1,
            ':' => text.push(' '),
            _ => {}
        }
        last = c;
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escaped_strings_and_nested_results() -> Result<(), serde_json::Error> {
        let v = json!({"a":[true,{},["{},\"[\\]"],[],{"x":null}],"b":"🧪"});
        assert_eq!(
            pretty(&RawValue::from_string(v.to_string())?),
            serde_json::to_string_pretty(&v)?
        );
        let raw = RawValue::from_string(r#"["\ud800",1e+21,0.000001]"#.to_owned())?;
        assert_eq!(pretty(&raw), "[\n  \"\\ud800\",\n  1e+21,\n  0.000001\n]");
        Ok(())
    }

    #[test]
    fn raw_arguments_survive() -> Result<(), String> {
        let args = arguments(
            "execute_api",
            r#"{"x":"\ud800","project_id":null}"#,
            &json!({"projectId":"p","environmentId":"e"}),
        )?;
        assert_eq!(
            args.get(),
            r#"{"x":"\ud800","project_id":null,"environment_id":"e"}"#
        );
        assert_eq!(
            arguments("execute_api", r#""😀""#, &json!({}))?.get(),
            r#"{"0":"\ud83d","1":"\ude00"}"#
        );
        Ok(())
    }
}
