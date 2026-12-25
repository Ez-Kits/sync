//! The core compiled to WebAssembly. The TypeScript package wraps these bindings and keeps
//! every type the app sees hand-written, so the bindings themselves stay untyped and small:
//! structured values cross as JSON text.

use ezsync_core::{reconcile, KeyConfig, PrimaryKey, Value};
use wasm_bindgen::prelude::*;

/// The `ez_sync_*` schema version the core reads and writes.
#[wasm_bindgen(js_name = schemaVersion)]
pub fn schema_version() -> u32 {
    ezsync_core::SCHEMA_VERSION
}

/// The outbox record id of `key_json` in a collection keyed by `primary_field_json` (a field
/// name or an array of them). Throws the TypeScript client's `TypeError` message on a bad key.
#[wasm_bindgen(js_name = recordId)]
pub fn record_id(
    collection: &str,
    primary_field_json: &str,
    key_json: Option<String>,
) -> Result<String, JsValue> {
    let primary_key = match Value::from_json(primary_field_json)
        .map_err(|e| JsValue::from_str(&e.to_string()))?
    {
        Value::Array(fields) => PrimaryKey::Composite(
            fields
                .iter()
                .map(|f| f.as_str().unwrap_or_default().into())
                .collect(),
        ),
        field => PrimaryKey::Single(field.as_str().unwrap_or("id").into()),
    };
    let key = key_json
        .as_deref()
        .map(Value::from_json)
        .transpose()
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    KeyConfig::new(collection, primary_key)
        .record_id(key.as_ref())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Where a remote event stands (`reconcile::classify`): 0 stale, 1 apply, 2 echo, 3 conflict.
#[wasm_bindgen]
pub fn classify(rev: Option<f64>, stored_rev: f64, pending: u32, push_conflict: bool) -> u8 {
    reconcile::classify(
        rev.map(|rev| rev as u64),
        stored_rev as u64,
        pending as usize,
        push_conflict,
    ) as u8
}
