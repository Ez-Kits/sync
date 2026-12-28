//! The native client for iOS and Android, as UniFFI exports it to Swift and Kotlin.
//!
//! [`ezsync::Client`] lives on one thread. An [`Engine`] gives it a thread of its own and takes
//! calls from any other, as async functions. Rows, keys and changes cross as JSON text: the
//! Swift package (`swift/`) and the Android library (`android/`) put the app's own types on top.
//! Apps use those, never this interface.

mod adapter;
mod engine;
mod types;

pub use adapter::{
    Checkpoint, PendingWrite, PullStream, PushBatch, PushFailure, ServerChange, SyncAdapter,
};
pub use engine::{open_engine, Engine};
pub use types::{
    Change, ChangeKind, CollectionConfig, Conflict, ConflictResolver, EngineConfig, EngineEvent,
    EventListener, PullState, Resolution, Server, SyncError, TokenProvider, Write,
};

uniffi::setup_scaffolding!("ezsync_mobile");
