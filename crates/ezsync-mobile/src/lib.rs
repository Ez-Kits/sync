//! The native client for iOS and Android, as UniFFI exports it to Swift and Kotlin.
//!
//! [`ezsync::Client`] lives on one thread. An [`Engine`] gives it a thread of its own and takes
//! calls from any other, as async functions. Rows, keys and changes cross as JSON text: the
//! Swift package (`swift/`) and the Android library (`android/`) put the app's own types on top.
//! Apps use those, never this interface. A [`Bridge`] is the same for React Native.

mod adapter;
mod bridge;
mod database;
mod engine;
mod types;

pub use adapter::{
    Checkpoint, PendingWrite, PullStream, PushBatch, PushFailure, ServerChange, SyncAdapter,
};
pub use bridge::{Bridge, BridgeListener};
pub use database::{DatabaseAdapter, DatabaseSteps, SqlStep, SqlValue};
pub use engine::{open_engine, Engine};
pub use types::{
    Change, ChangeKind, CollectionConfig, Conflict, ConflictResolver, EngineConfig, EngineEvent,
    EventListener, PullState, QueryRows, Resolution, Server, SyncError, TableConfig, TokenProvider,
    Write,
};

uniffi::setup_scaffolding!("ezsync_mobile");
