//! Node-API boundary for a single, local MQTT connection.
#![deny(unsafe_code)]

pub mod history;
pub mod port;

use napi::{Env, Error, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use std::{
    fs::{self, File},
    io::{BufWriter, ErrorKind, Read, Write},
    path::PathBuf,
};

struct Shard {
    file: File,
    length: u64,
}

impl Shard {
    fn read(self) -> Result<Option<String>> {
        let mut bytes = Vec::with_capacity(self.length.min(8 * 1024 * 1024) as usize);
        if self.file.take(self.length).read_to_end(&mut bytes).is_err() {
            // The original readJsonlText skips unreadable shards.
            return Ok(None);
        }
        if bytes.len() as u64 != self.length {
            return Err(Error::from_reason("读取期间消息分片被截断"));
        }
        Ok(Some(match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(err) => String::from_utf8_lossy(err.as_bytes()).into_owned(),
        }))
    }
}

/// Pin the click-time byte ranges before yielding to the Electron event loop.
/// Appending or rotating a shard must not change an in-flight read or export.
fn open_shards(paths: Vec<String>) -> Result<Vec<Shard>> {
    let mut shards = Vec::with_capacity(paths.len());
    for path in paths {
        match fs::symlink_metadata(&path) {
            Ok(meta) if !meta.is_file() => return Err(Error::from_reason("无效的消息分片")),
            Ok(_) => {}
            Err(_) => continue,
        }
        let file = match File::open(path) {
            Ok(file) => file,
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::PermissionDenied) => {
                continue;
            }
            // Do not silently truncate the export if the process ran out of handles.
            Err(e) => return Err(e.into()),
        };
        let length = file.metadata()?.len();
        shards.push(Shard { file, length });
    }
    Ok(shards)
}

#[napi]
pub fn prepare_message_export(paths: Vec<String>) -> Result<AsyncTask<PrepareTask>> {
    Ok(AsyncTask::new(PrepareTask(open_shards(paths)?)))
}

#[napi]
pub fn read_message_history(paths: Vec<String>, request: String) -> Result<AsyncTask<ReadTask>> {
    let query =
        history::Query::parse(&request).ok_or_else(|| Error::from_reason("无效的消息查询"))?;
    Ok(AsyncTask::new(ReadTask {
        query,
        shards: open_shards(paths)?,
    }))
}

pub struct ReadTask {
    query: history::Query,
    shards: Vec<Shard>,
}

#[napi(object)]
pub struct HistoryResult {
    pub rows: Vec<String>,
    pub legacy: Vec<String>,
}

impl Task for ReadTask {
    type Output = HistoryResult;
    type JsValue = HistoryResult;

    fn compute(&mut self) -> Result<HistoryResult> {
        let mut rows = Vec::new();
        let mut legacy = Vec::new();
        for shard in self.shards.drain(..) {
            let Some(text) = shard.read()? else { continue };
            // A legacy shard may fill the remaining page. Hand over it and the
            // rest of the snapshot in traversal order, never reopen live paths.
            if legacy.is_empty()
                && let Some(selected) = self.query.select(&text, self.query.limit - rows.len())
            {
                rows.extend(selected);
                if rows.len() == self.query.limit {
                    break;
                }
            } else {
                legacy.push(text);
            }
        }
        Ok(HistoryResult { rows, legacy })
    }

    fn resolve(&mut self, _env: Env, output: HistoryResult) -> Result<HistoryResult> {
        Ok(output)
    }
}

pub struct PrepareTask(Vec<Shard>);

impl Task for PrepareTask {
    type Output = MessageExport;
    type JsValue = MessageExport;

    fn compute(&mut self) -> Result<MessageExport> {
        let shards = self
            .0
            .drain(..)
            .filter_map(|shard| shard.read().transpose())
            .collect::<Result<Vec<_>>>()?;
        let batch = port::Batch::parse(&shards);
        // Give V8 the original bytes for legacy data, never re-open rotated paths.
        Ok(if batch.requires_js {
            MessageExport {
                batch: None,
                legacy_shards: Some(shards),
            }
        } else {
            MessageExport {
                batch: Some(batch),
                legacy_shards: None,
            }
        })
    }

    fn resolve(&mut self, _env: Env, output: MessageExport) -> Result<MessageExport> {
        Ok(output)
    }
}

#[napi]
pub struct MessageExport {
    batch: Option<port::Batch>,
    legacy_shards: Option<Vec<String>>,
}

#[napi]
impl MessageExport {
    #[napi]
    pub fn take_legacy_shards(&mut self) -> Option<Vec<String>> {
        self.legacy_shards.take()
    }

    #[napi]
    pub fn close(&mut self) {
        self.batch = None;
        self.legacy_shards = None;
    }

    #[napi]
    pub fn write_to(&mut self, destination: String, csv: bool) -> Result<AsyncTask<ExportTask>> {
        let batch = self
            .batch
            .take()
            .ok_or_else(|| Error::from_reason("消息导出已结束"))?;
        Ok(AsyncTask::new(ExportTask {
            batch,
            destination: destination.into(),
            csv,
        }))
    }
}

pub struct ExportTask {
    batch: port::Batch,
    destination: PathBuf,
    csv: bool,
}

#[napi(object)]
pub struct ExportResult {
    pub count: u32,
    pub bytes: f64,
}

impl Task for ExportTask {
    type Output = ExportResult;
    type JsValue = ExportResult;

    fn compute(&mut self) -> Result<ExportResult> {
        let dir = self
            .destination
            .parent()
            .ok_or_else(|| Error::from_reason("无效的导出路径"))?;
        fs::create_dir_all(dir)?;
        let mut builder = tempfile::Builder::new();
        builder.prefix(".kindra-mqtt-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Match fs.writeFileSync's default mode, subject to the user's umask.
            builder.permissions(fs::Permissions::from_mode(0o666));
        }
        let mut temp = builder.tempfile_in(dir)?;
        let count = {
            let mut out = BufWriter::with_capacity(128 * 1024, temp.as_file_mut());
            let count = self
                .batch
                .write(&mut out, self.csv)
                .map_err(Error::from_reason)?;
            out.flush()?;
            u32::try_from(count).map_err(|_| Error::from_reason("消息数量超出上限"))?
        };
        let bytes = temp.as_file().metadata()?.len() as f64;
        temp.persist(&self.destination)
            .map_err(|e| Error::from(e.error))?;
        Ok(ExportResult { count, bytes })
    }

    fn resolve(&mut self, _env: Env, output: ExportResult) -> Result<ExportResult> {
        Ok(output)
    }
}
