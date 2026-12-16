//! Standalone stdio entry. All tools, authorization and storage stay in the desktop app.
#![forbid(unsafe_code)]

mod js;
mod port;
mod transport;

use port::{project_tool, truthy};
use serde_json::{Value, json};
use std::{
    env,
    io::{self, BufRead, Write},
    sync::{Arc, Mutex, mpsc},
    thread,
};

fn defaults() -> Value {
    let read = |name: &str| env::var(format!("KINDRA_DEFAULT_{name}")).unwrap_or_default();
    json!({
        "projectId": read("PROJECT_ID"), "environmentId": read("ENVIRONMENT_ID"),
        "folderId": read("FOLDER_ID"), "hostPath": read("HOST_PATH"), "basePath": read("BASE_PATH")
    })
}

fn instructions(settings: &Value) -> String {
    let mut text = include_str!(concat!(env!("OUT_DIR"), "/instructions.txt")).to_owned();
    let mut first = true;
    for (key, field, note) in [
        ("projectId", "project_id", "调用工具时可省略，桥会自动补全"),
        (
            "environmentId",
            "environment_id",
            "执行、流程、环境与变量的读写类工具可省略；删除类工具仍须显式传入",
        ),
        (
            "folderId",
            "folder_id",
            "sync_openapi 导入、create_api/create_folder 新建时自动补全；upsert_api 新建请显式传 parent_id",
        ),
        ("hostPath", "host_path", "sync_openapi 自动补全"),
        ("basePath", "base_path", "sync_openapi 自动补全"),
    ] {
        if let Some(value) = settings[key].as_str().filter(|s| !s.is_empty()) {
            if first {
                text.push_str("\n\n本机通过 MCP 客户端环境变量配置的默认值：");
                first = false;
            }
            text.push_str(&format!("\n- {field}：{value}（{note}）"));
        }
    }
    text
}

fn reply(id: &Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"result":result})
}

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn list_tools(settings: &Value) -> Result<Value, String> {
    let empty = serde_json::value::RawValue::from_string("{}".into()).map_err(|e| e.to_string())?;
    let data = transport::call("__tools", &empty)?;
    let mut response: Value = serde_json::from_slice(&data).map_err(|_| "MCP 桥返回了无效 JSON")?;
    if response["ok"] != true {
        return Err(response["error"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("无法获取工具列表")
            .into());
    }
    let mut tools = Vec::new();
    let result = response
        .get_mut("result")
        .ok_or("Cannot read properties of undefined (reading 'tools')")?;
    if result.is_null() {
        return Err("Cannot read properties of null (reading 'tools')".into());
    }
    if let Some(catalog) = result.get_mut("tools").filter(|value| truthy(value)) {
        let catalog = catalog
            .as_array_mut()
            .ok_or("(result.result.tools || []).map is not a function")?;
        for tool in catalog {
            if tool.is_null() {
                return Err("Cannot read properties of null (reading 'name')".into());
            }
            let name = tool["name"].as_str().unwrap_or_default().to_owned();
            let input = tool
                .get_mut("input_schema")
                .map(Value::take)
                .unwrap_or(Value::Null);
            let schema = project_tool(name, input, settings.clone(), true)
                .map_err(|e| e.trim_start_matches("TypeError: ").to_owned())?;
            let mut info = json!({});
            for key in ["name", "description"] {
                if let Some(value) = tool.get_mut(key) {
                    info[key] = value.take();
                }
            }
            info["inputSchema"] = schema;
            tools.push(info);
        }
    }
    Ok(json!({"tools":tools}))
}

fn invoke(name: &str, args: &str, settings: &Value) -> Result<Option<String>, String> {
    let input = js::arguments(name, args, settings)?;
    let data = transport::call(name, &input)?;
    let response: js::Object =
        serde_json::from_slice(&data).map_err(|_| "MCP 桥返回了无效 JSON")?;
    if response.get("ok").map(|value| value.get()) != Some("true") {
        return Err(response
            .get("error")
            .and_then(|s| serde_json::from_str::<String>(s.get()).ok())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "工具调用失败".into()));
    }
    Ok(response.get("result").map(|value| js::pretty(value)))
}

fn tool_result(id: &Value, result: Result<Option<String>, String>) -> Value {
    let (text, failed) = match result {
        Ok(value) => (value, false),
        Err(reason) => (Some(reason), true),
    };
    let mut item = json!({"type":"text"});
    if let Some(text) = text {
        item["text"] = Value::String(text);
    }
    reply(id, json!({"content":[item],"isError":failed}))
}

struct Request {
    id: Value,
    method: Value,
    params: String,
}

impl Request {
    fn parse(line: &str) -> serde_json::Result<Option<Self>> {
        let raw: &serde_json::value::RawValue = serde_json::from_str(line)?;
        if !raw.get().starts_with('{') {
            return Ok(None);
        }
        let fields: js::Object = serde_json::from_str(raw.get())?;
        let Some(id) = fields.get("id") else {
            return Ok(None);
        };
        // Only a string can select an RPC. In particular, ["tools/call"]
        // must not become a valid call through JS string coercion.
        let method = match fields.get("method") {
            Some(s) => serde_json::from_str(s.get())?,
            None => json!("undefined"),
        };
        Ok(Some(Self {
            id: serde_json::from_str(id.get())?,
            method,
            params: fields
                .get("params")
                .map(|p| p.get())
                .unwrap_or("{}")
                .to_owned(),
        }))
    }
}

fn handle(message: Request, settings: &Value) -> Value {
    let id = &message.id;
    match message.method.as_str().unwrap_or_default() {
        "initialize" => {
            let params: Value = serde_json::from_str(&message.params).unwrap_or(Value::Null);
            let version = &params["protocolVersion"];
            let protocol = if truthy(version) {
                version.clone()
            } else {
                json!("2024-11-05")
            };
            reply(
                id,
                json!({
                    "protocolVersion": protocol,
                    "capabilities":{"tools":{"listChanged":false}},
                    "serverInfo":{"name":"KindraAPI","version":"1.1.0"},
                    "instructions":instructions(settings)
                }),
            )
        }
        "ping" | "shutdown" => reply(id, json!({})),
        "tools/list" => match list_tools(settings) {
            Ok(tools) => reply(id, tools),
            Err(reason) => error(id, -32603, &reason),
        },
        "tools/call" => {
            let params: js::Object = serde_json::from_str(&message.params).unwrap_or_default();
            let Some(name) = params
                .get("name")
                .and_then(|s| serde_json::from_str::<String>(s.get()).ok())
                .filter(|s| !s.is_empty())
            else {
                return error(id, -32602, "tools/call 缺少 name");
            };
            let args = params.get("arguments").map(|s| s.get()).unwrap_or("{}");
            tool_result(id, invoke(&name, args, settings))
        }
        _ => error(
            id,
            -32601,
            &format!("不支持的方法：{}", port::js_text(&message.method)),
        ),
    }
}

// Lock for the complete line, including the newline, so even large, concurrent
// responses cannot interleave. Nothing except JSON-RPC is written to stdout.
fn write_reply(response: Value) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(&response)?;
    bytes.push(b'\n');
    let mut out = io::stdout().lock();
    out.write_all(&bytes)?;
    out.flush()
}

// Start workers only for requests that actually contact the desktop. Bound
// both connections and queued requests if an MCP client gets ahead of us.
fn workers(settings: &Value) -> mpsc::SyncSender<Request> {
    let (send, receive) = mpsc::sync_channel(64);
    let queue = Arc::new(Mutex::new(receive));
    for _ in 0..8 {
        let queue = Arc::clone(&queue);
        let settings = settings.clone();
        thread::spawn(move || {
            loop {
                let request = match queue.lock() {
                    Ok(receiver) => receiver.recv(),
                    Err(_) => return,
                };
                let Ok(request) = request else { return };
                if write_reply(handle(request, &settings)).is_err() {
                    return;
                }
            }
        });
    }
    send
}

fn main() -> io::Result<()> {
    let settings = defaults();
    let mut pool = None;
    let mut stdin = io::stdin().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        if stdin.read_until(b'\n', &mut line)? == 0 || line.last() != Some(&b'\n') {
            return Ok(());
        }
        let raw = String::from_utf8_lossy(&line);
        let raw =
            raw.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
        if raw.is_empty() {
            continue;
        }
        let message = match Request::parse(raw) {
            Ok(Some(request)) => request,
            Ok(None) => continue, // Notifications receive no replies.
            Err(_) => {
                write_reply(error(&Value::Null, -32700, "无效的 JSON"))?;
                continue;
            }
        };
        if matches!(message.method.as_str(), Some("tools/list" | "tools/call")) {
            let send = pool.get_or_insert_with(|| workers(&settings));
            if let Err(e) = send.try_send(message) {
                let request = match e {
                    mpsc::TrySendError::Full(r) => r,
                    mpsc::TrySendError::Disconnected(_) => return Ok(()),
                };
                let reason = "MCP 并发请求过多，请稍后重试";
                write_reply(if request.method == "tools/list" {
                    error(&request.id, -32603, reason)
                } else {
                    tool_result(&request.id, Err(reason.into()))
                })?;
            }
        } else {
            let shutdown = message.method == "shutdown";
            write_reply(handle(message, &settings))?;
            if shutdown {
                return Ok(());
            }
        }
    }
}
