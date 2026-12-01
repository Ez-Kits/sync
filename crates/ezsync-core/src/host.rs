//! What the host provides. Methods are `async fn` without a `Send` bound, so a browser host
//! can implement them with JavaScript promises and a native host with any executor.
#![allow(async_fn_in_trait)]

use ezsync_protocol::{Change, PullReply, PullRequest, PushReply, PushRequest, Row};
use serde_json::Value;

use crate::{Dialect, Result};

/// Rows of a statement, positional, with the column names.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

/// The local database. The browser host wraps a `DBStorage` (sql.js, SQLite WASM, wa-sqlite,
/// PGlite); the native host wraps `rusqlite`.
pub trait Executor {
    type Tx: Transaction;
    fn dialect(&self) -> Dialect;
    /// Open a transaction. The host serves no other statement until it ends.
    async fn begin(&self) -> Result<Self::Tx>;
}

pub trait Transaction {
    async fn exec(&mut self, sql: &str, params: &[Value]) -> Result<QueryResult>;
    async fn commit(self) -> Result<()>;
    async fn rollback(self) -> Result<()>;
}

/// The connection to the sync server (the `SyncAdapter` contract, request/response form).
pub trait Transport {
    /// Resolves only once the server durably accepted or refused the events.
    async fn push(&self, request: PushRequest) -> Result<PushReply>;
    async fn pull(&self, request: PullRequest) -> Result<PullReply>;
}

pub trait Host {
    fn now_ms(&self) -> u64;
    /// A random, unique id (a UUID in both hosts).
    fn random_id(&self) -> String;
}

#[derive(Debug, Clone, PartialEq)]
pub enum Resolution {
    /// Keep the local row; its pending writes are pushed after the remote revision.
    Local,
    /// Take the remote change and discard the record's pending writes.
    Remote,
}

/// Decides a remote change that meets a record with unpushed local writes (ADR-12, ADR-20).
pub trait Resolver {
    fn resolve(&self, remote: &Change, local: Option<&Row>) -> Resolution;
}

/// The default: local writes win.
#[derive(Debug, Clone, Copy, Default)]
pub struct LocalWins;

impl Resolver for LocalWins {
    fn resolve(&self, _: &Change, _: Option<&Row>) -> Resolution {
        Resolution::Local
    }
}
