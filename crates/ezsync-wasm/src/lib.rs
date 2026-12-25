//! The core compiled to WebAssembly. The TypeScript package wraps these bindings and keeps
//! every type the app sees hand-written, so the bindings themselves stay untyped and small.

use wasm_bindgen::prelude::*;

/// The `ez_sync_*` schema version the core reads and writes.
#[wasm_bindgen(js_name = schemaVersion)]
pub fn schema_version() -> u32 {
    ezsync_core::SCHEMA_VERSION
}
