//! EzSync for native Rust apps: the shared sync core with SQLite storage.
//!
//! A [`Client`] keeps the app's synced rows and the outbox of local writes in one SQLite
//! database, and syncs them through a transport (see [`core::engine::Transport`]) with the
//! same rules as the browser client: writes are pushed in order and retried, refused writes are
//! parked, pulled batches commit with their checkpoint, and conflicts go through a resolver.
//!
//! The client runs on tokio's current thread: create and use it inside a
//! `tokio::task::LocalSet`.
//!
//! ```no_run
//! use ezsync::{Client, Collection};
//! use serde::{Deserialize, Serialize};
//!
//! #[derive(Collection, Serialize, Deserialize)]
//! #[ezsync(name = "todos")]
//! struct Todo {
//!     id: String,
//!     title: String,
//! }
//!
//! # async fn run() -> Result<(), ezsync::Error> {
//! let client = Client::builder().path("app.db").collection::<Todo>().build().await?;
//! client.insert(&Todo { id: "1".into(), title: "Write docs".into() }).await?;
//! let todos: Vec<Todo> = client.all()?;
//! # Ok(())
//! # }
//! ```
//!
//! Key fields must be fields of the struct, as serialized:
//!
//! ```compile_fail
//! #[derive(ezsync::Collection, serde::Serialize, serde::Deserialize)]
//! #[ezsync(key = "uuid")]
//! struct Todo {
//!     id: String,
//! }
//! ```
//!
//! ```compile_fail
//! #[derive(ezsync::Collection, serde::Serialize, serde::Deserialize)]
//! #[ezsync(key())]
//! struct Todo {
//!     id: String,
//! }
//! ```
//!
//! ```compile_fail
//! #[derive(ezsync::Collection, serde::Serialize, serde::Deserialize)]
//! #[ezsync(table = "todos")]
//! struct Todo {
//!     id: String,
//! }
//! ```
//!
//! ```compile_fail
//! #[derive(ezsync::Collection, serde::Serialize, serde::Deserialize)]
//! enum Todo {
//!     One,
//! }
//! ```

mod client;
mod database;
#[cfg(feature = "durable-object")]
mod durable_object;
mod runtime;
mod sqlite;
mod value;

pub use client::{
    Change, ChangeKind, Client, ClientBuilder, Collection, Conflict, Error, Resolution, SyncEvent,
};
pub use database::{DatabaseAdapter, DatabaseTransaction, SqlValue, Table, TransactionBody};
#[cfg(feature = "durable-object")]
pub use durable_object::DurableObject;
pub use ezsync_core as core;
pub use ezsync_core::pull_state::CollectionPullState;
pub use ezsync_core::PrimaryKey;
pub use ezsync_macros::Collection;
pub use ezsync_protocol as protocol;
pub use sqlite::QueryRows;
pub use value::{from_core, to_core};
