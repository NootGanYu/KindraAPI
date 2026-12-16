//! File-independent MQTT export, shared with the rust-anything comparison.
use serde_json::Value;
use std::io::Write;

const COLUMNS: [&str; 11] = [
    "seq",
    "connection_id",
    "session_id",
    "direction",
    "topic",
    "payload",
    "payload_encoding",
    "payload_bytes",
    "qos",
    "retain",
    "received_at",
];

// JSON.stringify orders integer keys first and formats numbers as JS doubles.
// For legacy data that can depend on these rules, use the original JS snapshot.
fn needs_js(value: &Value) -> bool {
    match value {
        Value::Number(n) => n
            .as_i64()
            .is_none_or(|i| i.unsigned_abs() > 9_007_199_254_740_991),
        Value::Object(map) => map
            .iter()
            .any(|(key, v)| key.parse::<u32>().is_ok() || needs_js(v)),
        Value::Array(items) => items.iter().any(needs_js),
        _ => false,
    }
}

fn write_cell(out: &mut impl Write, value: &Value) -> std::io::Result<()> {
    match value {
        Value::Null => Ok(()),
        Value::String(s) if s.contains([',', '"', '\n', '\r']) => {
            write!(out, "\"{}\"", s.replace('"', "\"\""))
        }
        Value::String(s) => out.write_all(s.as_bytes()),
        other => write!(out, "{other}"),
    }
}

fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

pub struct Batch {
    rows: Vec<Value>,
    pub requires_js: bool,
}

impl Batch {
    pub fn parse(shards: &[String]) -> Self {
        let mut rows = Vec::new();
        let mut requires_js = false;
        for line in shards.iter().flat_map(|s| s.split('\n')) {
            let line = line.trim_matches(js_space);
            if line.is_empty() {
                continue;
            }
            let Ok(row) = serde_json::from_str::<Value>(line) else {
                // A partial write is normally skipped. V8 can also read some
                // inputs (e.g. lone UTF-16 surrogates) that serde cannot.
                requires_js = true;
                continue;
            };
            requires_js |= row["seq"].as_u64().is_none()
                || needs_js(&row)
                || COLUMNS
                    .iter()
                    .any(|key| matches!(row[*key], Value::Array(_) | Value::Object(_)));
            rows.push(row);
        }
        rows.sort_by_key(|row| row["seq"].as_u64());
        Self { rows, requires_js }
    }

    pub fn write(&self, mut out: impl Write, csv: bool) -> Result<usize, String> {
        let err = |e: std::io::Error| e.to_string();
        if (csv || self.rows.len() > 1) && self.rows.iter().any(Value::is_null) {
            return Err("TypeError: Cannot read properties of null (reading 'seq')".into());
        }
        if csv {
            writeln!(out, "{}", COLUMNS.join(",")).map_err(err)?;
        }
        for row in &self.rows {
            if csv {
                for (i, key) in COLUMNS.iter().enumerate() {
                    if i != 0 {
                        out.write_all(b",").map_err(err)?;
                    }
                    write_cell(&mut out, &row[*key]).map_err(err)?;
                }
            } else {
                serde_json::to_writer(&mut out, row).map_err(|e| e.to_string())?;
            }
            out.write_all(b"\n").map_err(err)?;
        }
        Ok(self.rows.len())
    }
}

/// In-memory binding for comparison with encodeMessageBatch. The Electron
/// adapter uses the same parser and writer with a file sink instead.
pub fn encode_message_batch(shards: Vec<String>, csv: bool) -> Result<Value, String> {
    let mut bytes = Vec::new();
    let count = Batch::parse(&shards).write(&mut bytes, csv)?;
    let content = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "content": content, "count": count }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_and_newlines() -> Result<(), String> {
        let a = r#"{"seq":2,"topic":"a,b","retain":false}"#;
        let b = r#"{"seq":1,"payload":"中文\"\n"}"#;
        let data = vec![format!("\u{feff}{a}\r\n{{"), format!("{b}\n{a}")];
        let batch = Batch::parse(&data);
        let mut json = Vec::new();
        assert_eq!(batch.write(&mut json, false)?, 3);
        assert_eq!(json, format!("{b}\n{a}\n{a}\n").as_bytes());
        let csv = encode_message_batch(data, true)?;
        let content = csv["content"].as_str().ok_or("expected string")?;
        assert!(content.contains("\"a,b\""));
        assert!(content.contains("\"中文\"\"\n\""));
        Ok(())
    }

    #[test]
    fn empty_and_legacy() -> Result<(), String> {
        assert_eq!(encode_message_batch(vec![], false)?["content"], "");
        assert_eq!(
            encode_message_batch(vec![], true)?["content"],
            COLUMNS.join(",") + "\n"
        );
        assert!(Batch::parse(&[r#"{"seq":1,"properties":{"2":0}}"#.into()]).requires_js);
        assert!(Batch::parse(&[r#"{"seq":1,"payload":"\ud800"}"#.into()]).requires_js);
        assert!(!Batch::parse(&[r#"{"seq":1,"payload":"🙂"}"#.into()]).requires_js);
        Ok(())
    }

    #[test]
    fn route_nonstandard_records_to_the_original_decoder() {
        for data in [
            r#"{"seq":1,"payload":["a","b"]}"#,
            r#"{"seq":1,"payload":{"toString":1}}"#,
            r#"{"seq":"4"}"#,
            r#"{"seq":1,"payload_bytes":9007199254740993}"#,
            r#"{"seq":1,"payload_bytes":1e999}"#,
            r#"{"seq":1,"properties":{"score":0.01}}"#,
            "null",
        ] {
            assert!(Batch::parse(&[data.into()]).requires_js);
        }
        assert!(encode_message_batch(vec!["null\n{}".into()], false).is_err());
        assert!(encode_message_batch(vec!["null".into()], true).is_err());
    }
}
