//! Select original JSONL lines. V8 keeps ownership of previews and field decoding.
use serde_json::Value;

fn integer(value: &Value) -> Option<i64> {
    let n = value.as_f64()?;
    (n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0).then_some(n as i64)
}

pub struct Query {
    pub limit: usize,
    latest: bool,
    seq: Option<i64>,
    after: Option<i64>,
    topic: String,
    search: String,
}

impl Query {
    pub fn parse(request: &str) -> Option<Self> {
        let value: Value = serde_json::from_str(request).ok()?;
        let limit = integer(value.get("limit")?)?;
        if !(1..=5000).contains(&limit) {
            return None;
        }
        let optional_seq = |key: &str| match value.get(key) {
            Some(n) => Some(Some(integer(n)?)),
            None => Some(None),
        };
        let filter = |key: &str| match value.get(key) {
            Some(s) => Some(s.as_str()?.to_owned()),
            None => Some(String::new()),
        };
        Some(Self {
            limit: limit as usize,
            latest: value.get("latest")?.as_bool()?,
            seq: optional_seq("seq")?,
            after: optional_seq("afterSeq")?,
            topic: filter("topic")?,
            search: filter("search")?,
        })
    }

    /// None hands this entire shard back to the tolerant JavaScript reader.
    pub fn select(&self, text: &str, remaining: usize) -> Option<Vec<String>> {
        let mut lines = text.split('\n');
        let mut rows = Vec::new();
        while rows.len() < remaining {
            let line = if self.latest {
                lines.next_back()
            } else {
                lines.next()
            };
            let Some(line) = line else { break };
            let line = line
                .trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
            if line.is_empty() {
                continue;
            }
            let row: Value = serde_json::from_str(line).ok()?;
            let seq = integer(row.get("seq")?)?;
            let topic = row.get("topic")?.as_str()?;
            let payload = row.get("payload")?.as_str()?;
            if self.seq.is_some_and(|s| seq != s)
                || self.after.is_some_and(|s| seq <= s)
                || !topic.contains(&self.topic)
            {
                continue;
            }
            if !self.search.is_empty() {
                let found = if self.search.contains('\n') {
                    format!("{topic}\n{payload}").contains(&self.search)
                } else {
                    topic.contains(&self.search) || payload.contains(&self.search)
                };
                if !found {
                    continue;
                }
            }
            rows.push(line.to_owned());
        }
        Some(rows)
    }
}

/// The rust-anything bridge uses the same shard selector as the asynchronous task.
pub fn select_message_lines(text: String, request: String) -> Result<Option<Vec<String>>, String> {
    Ok(Query::parse(&request).and_then(|q| q.select(&text, q.limit)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traversal_and_remaining_page() -> Result<(), String> {
        let first = r#"{"seq":1,"topic":"a","payload":"first"}"#;
        let middle = r#"{"seq":2,"topic":"中","payload":"hello\nworld"}"#;
        let last = r#"{"seq":3,"topic":"a","payload":"last"}"#;
        let text = format!("\u{feff}{first}\r\n{middle}\n\n{last}\n");
        let q = Query::parse(r#"{"latest":true,"limit":3}"#).ok_or("latest")?;
        assert_eq!(q.select(&text, 1), Some(vec![last.into()]));
        let q = Query::parse(r#"{"latest":false,"limit":3,"afterSeq":1}"#).ok_or("cursor")?;
        assert_eq!(q.select(&text, 1), Some(vec![middle.into()]));
        let request = r#"{"latest":true,"search":"中\nhello","limit":1}"#;
        assert_eq!(
            select_message_lines(text, request.into())?,
            Some(vec![middle.into()])
        );
        Ok(())
    }

    #[test]
    fn do_not_drop_legacy_rows() -> Result<(), String> {
        let q = Query::parse(r#"{"latest":false,"limit":2}"#).ok_or("cursor")?;
        let first = r#"{"seq":1,"topic":"","payload":""}"#;
        for tail in [
            r#"{"seq":2,"topic":"","payload":"\ud800"}"#,
            r#"{"seq":2,"topic":"","payload":"","extra":1e400}"#,
            r#"{"seq":2,"topic":"","payload":4}"#,
            r#"{"seq":"#,
        ] {
            let text = format!("{first}\n{tail}");
            assert!(q.select(&text, 2).is_none());
            assert_eq!(q.select(&text, 1), Some(vec![first.into()]));
        }
        Ok(())
    }
}
