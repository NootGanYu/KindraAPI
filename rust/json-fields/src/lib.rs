//! Compact results only. Samples and metadata that are not needed stay in JS.
#![deny(unsafe_code)]

mod port;
use napi_derive::napi;

#[napi]
pub fn project_document_fields(
    raw: String,
    docs_json: String,
    schema: bool,
) -> napi::Result<String> {
    let result =
        port::project_document_fields(raw, docs_json, schema).map_err(napi::Error::from_reason)?;
    serde_json::to_string(&result).map_err(|error| napi::Error::from_reason(error.to_string()))
}
