//! EzSync's sync engine. It owns the sync rules and the `ez_sync_*` tables, and does no I/O
//! itself: the host gives it SQL ([`Executor`]), a server connection ([`Transport`]), a clock
//! and ids ([`Host`]), and a conflict policy ([`Resolver`]). The same code runs natively and,
//! compiled to WebAssembly, in the browser.

mod engine;
mod error;
mod host;
mod sql;
mod store;

pub use engine::{CollectionConfig, Engine, Mutation, PushOutcome, SyncReport};
pub use error::{Error, Result};
pub use ezsync_protocol as protocol;
pub use host::{
    Executor, Host, LocalWins, QueryResult, Resolution, Resolver, Transaction, Transport,
};
pub use sql::{Dialect, SCHEMA_VERSION};
