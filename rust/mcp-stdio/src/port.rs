//! Pure projection shared by the CLI and the rust-anything comparison harness.
#![forbid(unsafe_code)]

use serde_json::{Value, json};

fn accepts_environment(name: &str) -> bool {
    matches!(
        name,
        "execute_api"
            | "create_execution_flow"
            | "update_execution_flow"
            | "execute_flow"
            | "switch_environment"
            | "update_environment"
            | "list_environment_servers"
            | "create_environment_server"
            | "update_environment_server"
            | "get_environment_variables"
            | "upsert_environment_variable"
    )
}

pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn spread(input: Value) -> Value {
    match input {
        Value::Object(_) => input,
        Value::Array(items) => Value::Object(
            items
                .into_iter()
                .enumerate()
                .map(|(index, value)| (index.to_string(), value))
                .collect(),
        ),
        Value::String(text) => Value::Object(
            // Object spread indexes UTF-16 units, including each half of a pair.
            text.encode_utf16()
                .enumerate()
                .map(|(index, unit)| (index.to_string(), crate::js::utf16_string(&[unit])))
                .collect(),
        ),
        _ => json!({}),
    }
}

pub fn js_text(value: &Value) -> String {
    match value {
        Value::Object(_) => "[object Object]".into(),
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| {
                if item.is_null() {
                    String::new()
                } else {
                    js_text(item)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        _ => value.to_string(),
    }
}

fn property_error(key: &str, input: &Value) -> String {
    let kind = if input.is_boolean() {
        "boolean"
    } else if input.is_string() {
        "string"
    } else {
        "number"
    };
    format!(
        "TypeError: Cannot create property '{key}' on {kind} '{}'",
        js_text(input)
    )
}

fn relax(mut input: Value, project: bool, environment: bool) -> Result<Value, String> {
    if !truthy(&input) {
        input = json!({"type":"object","properties":{}});
    }
    if input.is_array() {
        return Ok(input);
    }
    if !input.is_object() {
        return Err(property_error("properties", &input));
    }
    if let Some(keys) = input.get_mut("required").and_then(Value::as_array_mut) {
        keys.retain(|key| {
            !(project && key == "project_id" || environment && key == "environment_id")
        });
    }
    if !truthy(&input["properties"]) {
        input["properties"] = json!({});
    }
    for (enabled, key, label, subject) in [
        (project, "project_id", "项目 ID", "项目"),
        (environment, "environment_id", "环境 env_id", "环境"),
    ] {
        if enabled
            && let Some(property) = input["properties"].get_mut(key)
            && truthy(property)
            && !property.is_array()
        {
            if !property.is_object() {
                return Err(property_error("description", property));
            }
            let description = if truthy(&property["description"]) {
                js_text(&property["description"])
            } else {
                label.to_owned()
            };
            property["description"] =
                json!(format!("{description}；本机已配置默认{subject}，可省略"));
        }
    }
    Ok(input)
}

pub fn project_tool(
    name: String,
    input: Value,
    defaults: Value,
    schema: bool,
) -> Result<Value, String> {
    // In strict JS, assigning properties to a primitive fails before looking up defaults.
    if schema && truthy(&input) && !input.is_object() && !input.is_array() {
        return relax(input, false, false);
    }
    if defaults.is_null() {
        return Err("TypeError: Cannot read properties of null (reading 'projectId')".into());
    }
    let project = truthy(&defaults["projectId"]);
    let environment = truthy(&defaults["environmentId"]) && accepts_environment(&name);
    if schema {
        return relax(input, project, environment);
    }
    let mut args = spread(input);
    let mut fill = |key: &str, setting: &str| {
        if args.get(key).is_none() && truthy(&defaults[setting]) {
            args[key] = defaults[setting].clone();
        }
    };
    fill("project_id", "projectId");
    if environment {
        fill("environment_id", "environmentId");
    }
    match name.as_str() {
        "sync_openapi" => {
            fill("folder_id", "folderId");
            fill("host_path", "hostPath");
            fill("base_path", "basePath");
        }
        "create_api" | "create_folder" => fill("parent_id", "folderId"),
        _ => {}
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_infer_destructive_targets() -> Result<(), String> {
        let defaults = json!({"projectId":"p","environmentId":"e","folderId":"f"});
        for tool in [
            "delete_environment",
            "delete_environment_server",
            "delete_environment_variable",
            "upsert_api",
        ] {
            assert_eq!(
                project_tool(tool.into(), json!({}), defaults.clone(), false)?,
                json!({"project_id":"p"})
            );
        }
        Ok(())
    }

    #[test]
    fn explicit_values_survive() -> Result<(), String> {
        let args = json!({"project_id":null,"environment_id":""});
        let defaults = json!({"projectId":"p","environmentId":"e"});
        assert_eq!(
            project_tool("execute_api".into(), args.clone(), defaults.clone(), false)?,
            args
        );
        let schema = json!({"required":["project_id","environment_id","name"]});
        let result = project_tool("execute_api".into(), schema, defaults, true)?;
        assert_eq!(result["required"], json!(["name"]));
        assert_eq!(result["properties"], json!({}));
        let empty = project_tool("list_projects".into(), json!({}), json!({}), true)?;
        assert!(empty.get("required").is_none());
        Ok(())
    }
}
