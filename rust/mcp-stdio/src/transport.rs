//! One connection per tool request. Reload the descriptor so a running client
//! follows desktop restarts, port changes and token rotation.
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{BufRead, BufReader, Error, ErrorKind, Write},
    net::{TcpStream, ToSocketAddrs},
    path::PathBuf,
    time::Duration,
};

const TIMEOUT: Duration = Duration::from_secs(30);

fn setting(field: &str) -> Option<String> {
    ["KINDRAAPI", "API_WORKBENCH"].iter().find_map(|prefix| {
        env::var(format!("{prefix}_MCP_{field}"))
            .ok()
            .filter(|s| !s.is_empty())
    })
}

fn info_path() -> PathBuf {
    if let Some(file) = setting("INFO") {
        return file.into();
    }
    let base = if cfg!(windows) {
        PathBuf::from(env::var_os("APPDATA").unwrap_or_default())
    } else {
        env::home_dir()
            .unwrap_or_default()
            .join(if cfg!(target_os = "macos") {
                "Library/Application Support"
            } else {
                ".config"
            })
    };
    let current = base.join("KindraAPI/mcp_info.json");
    let old = base.join("api-workbench/mcp_info.json");
    if !current.exists() && old.exists() {
        old
    } else {
        current
    }
}

struct Endpoint {
    host: String,
    port: u16,
    token: String,
}

fn port_number(s: &str) -> Option<f64> {
    let text = s.trim().to_ascii_lowercase();
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = text.strip_prefix(prefix) {
            return u64::from_str_radix(digits, radix).ok().map(|n| n as f64);
        }
    }
    text.parse().ok()
}

fn endpoint() -> Result<Endpoint, String> {
    if let (Some(host), Some(port), Some(token)) =
        (setting("HOST"), setting("PORT"), setting("TOKEN"))
    {
        // An invalid explicit endpoint must never silently retarget a write.
        let number = port_number(&port).ok_or("MCP 端口无效")?;
        if number.fract() != 0.0 || !(1.0..=65535.0).contains(&number) {
            return Err(format!(
                "Port should be >= 0 and < 65536. Received type number ({number})."
            ));
        }
        let port = number as u16;
        return Ok(Endpoint { host, port, token });
    }
    let file = info_path();
    let invalid = || {
        format!(
            "无法读取 MCP 描述文件 {}。请先启动 KindraAPI 并在「配置 → MCP」中开启服务。",
            file.display()
        )
    };
    let raw: Value =
        serde_json::from_slice(&fs::read(&file).map_err(|_| invalid())?).map_err(|_| invalid())?;
    let port = match &raw["port"] {
        Value::String(s) => port_number(s),
        n => n.as_f64(),
    }
    .filter(|n| n.fract() == 0.0 && (1.0..=65535.0).contains(n))
    .ok_or_else(invalid)? as u16;
    Ok(Endpoint {
        host: raw["host"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("127.0.0.1")
            .to_owned(),
        port,
        token: raw["token"].as_str().unwrap_or_default().to_owned(),
    })
}

impl Endpoint {
    fn connect(&self) -> std::io::Result<TcpStream> {
        let mut last = Error::new(ErrorKind::AddrNotAvailable, "无法解析 MCP 地址");
        for addr in (self.host.as_str(), self.port).to_socket_addrs()? {
            match TcpStream::connect_timeout(&addr, TIMEOUT) {
                Ok(socket) => {
                    socket.set_read_timeout(Some(TIMEOUT))?;
                    socket.set_write_timeout(Some(TIMEOUT))?;
                    return Ok(socket);
                }
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    fn error(&self, e: Error) -> String {
        if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) {
            "连接 KindraAPI 超时".to_owned()
        } else {
            format!(
                "无法连接 KindraAPI（{}:{}）：{e}。请确认应用正在运行且 MCP 已开启。",
                self.host, self.port
            )
        }
    }
}

pub fn call(tool: &str, args: &serde_json::value::RawValue) -> Result<Vec<u8>, String> {
    let info = endpoint()?;
    let mut socket = info.connect().map_err(|e| info.error(e))?;
    let request = format!(
        "{{\"id\":1,\"tool\":{},\"args\":{},\"token\":{}}}\n",
        json!(tool),
        args.get(),
        json!(info.token)
    );
    socket
        .write_all(request.as_bytes())
        .map_err(|e| info.error(e))?;
    let mut line = Vec::new();
    BufReader::new(socket)
        .read_until(b'\n', &mut line)
        .map_err(|e| info.error(e))?;
    if line.last() != Some(&b'\n') {
        return Err("MCP 桥在返回完整响应前断开了连接".into());
    }
    Ok(line)
}
