//! What the commands take and return; `guest-js` has the TypeScript side.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A statement, as the TypeScript `DBQuery`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Query {
    pub sql: String,
    pub params: Vec<Value>,
    pub method: Method,
    #[serde(default)]
    pub row_mode: RowMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Method {
    Run,
    All,
    Get,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RowMode {
    #[default]
    Array,
    Object,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueryResult {
    pub rows: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affected_rows: Option<u64>,
}
