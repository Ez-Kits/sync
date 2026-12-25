//! EzSync's sync engine.
//!
//! The engine owns every sync rule (the outbox, serialized pushes, checkpointed pulls,
//! revisions, conflict reconciliation and the parking of refused writes) and the `ez_sync_*`
//! tables. It does no I/O itself: the host supplies SQL, a server connection, a clock and a
//! conflict policy through traits, so the same code runs natively and, compiled to
//! WebAssembly, in the browser. See `architecture.md` for the rules it implements.
#![no_std]

extern crate alloc;

pub mod engine;
pub mod event;
pub mod host;
pub mod json;
pub mod key;
pub mod pending;
pub mod policy;
pub mod pull_state;
pub mod push;
pub mod reconcile;
pub mod store;
#[cfg(test)]
mod testing;
pub mod value;

pub use event::{Event, Op};
pub use key::{KeyConfig, KeyError, PrimaryKey, RecordKey};
pub use reconcile::Decision;
pub use value::{Map, Value};

/// Version of the `ez_sync_*` tables the engine reads and writes. It matches the schema the
/// TypeScript adapters create, so a database written by them opens unchanged.
pub const SCHEMA_VERSION: u32 = 6;

/// Whether a database whose `ez_sync_meta` records `stored` (none when the table is new) needs
/// the create script run (ADR-4). The script is idempotent, so a later version only skips it.
pub fn needs_schema_upgrade(stored: Option<u32>) -> bool {
    stored.is_none_or(|version| version < SCHEMA_VERSION)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrades_new_and_older_databases_only() {
        assert!(needs_schema_upgrade(None));
        assert!(needs_schema_upgrade(Some(5)));
        assert!(!needs_schema_upgrade(Some(SCHEMA_VERSION)));
        assert!(!needs_schema_upgrade(Some(SCHEMA_VERSION + 1)));
    }
}
