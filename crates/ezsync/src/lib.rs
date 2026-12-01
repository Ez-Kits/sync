//! EzSync for native Rust apps. The sync rules live in [`ezsync_core`]; this crate adds what a
//! native host needs: SQLite through `rusqlite`, an HTTP transport to the sync server, and a
//! typed collection API.
//!
//! ```no_run
//! use ezsync::{Client, Collection};
//! use serde::{Deserialize, Serialize};
//!
//! #[derive(Serialize, Deserialize)]
//! struct Todo { id: String, title: String, status: String }
//!
//! impl Collection for Todo {
//!     const NAME: &'static str = "todos";
//!     const PRIMARY_KEY: &'static str = "id";
//!     const COLUMNS: &'static [&'static str] = &["id", "title", "status"];
//! }
//!
//! # async fn run() -> ezsync::Result<()> {
//! let client = Client::open("todos.db", "http://localhost:8787", &[Todo::config()])?;
//! client.initialize().await?;
//! client.insert(&Todo { id: "1".into(), title: "Buy milk".into(), status: "open".into() }).await?;
//! client.sync().await?;
//! let todos: Vec<Todo> = client.all().await?;
//! # Ok(()) }
//! ```

use std::rc::Rc;
use std::time::{SystemTime, UNIX_EPOCH};

use ezsync_core::protocol::{PullReply, PullRequest, PushReply, PushRequest};
pub use ezsync_core::{CollectionConfig, Dialect, Error, Mutation, Result, SyncReport};
use ezsync_core::{Engine, Executor, Host, QueryResult, Transaction, Transport};
use rusqlite::types::{ToSqlOutput, ValueRef};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

/// A synced collection, described by the app's own type. (A `#[derive(Collection)]` macro
/// replaces these impls in the full crate.)
pub trait Collection: Serialize + DeserializeOwned {
    const NAME: &'static str;
    const PRIMARY_KEY: &'static str;
    const COLUMNS: &'static [&'static str];

    fn config() -> CollectionConfig {
        CollectionConfig {
            name: Self::NAME.into(),
            primary_key: Self::PRIMARY_KEY.into(),
            columns: Self::COLUMNS.iter().map(|c| (*c).into()).collect(),
        }
    }
}

/// The native client: SQLite on disk, HTTP to the sync server.
pub struct Client {
    engine: Engine<SqliteExecutor, HttpTransport, SystemHost>,
    connection: Rc<rusqlite::Connection>,
}

impl Client {
    pub fn open(path: &str, server_url: &str, collections: &[CollectionConfig]) -> Result<Self> {
        let connection = Rc::new(rusqlite::Connection::open(path).map_err(storage)?);
        let engine = Engine::new(
            SqliteExecutor(connection.clone()),
            HttpTransport {
                base_url: server_url.trim_end_matches('/').into(),
            },
            SystemHost,
            collections.to_vec(),
        );
        Ok(Client { engine, connection })
    }

    /// Run the app's own schema SQL (its tables), outside any sync bookkeeping.
    pub fn migrate(&self, sql: &str) -> Result<()> {
        self.connection.execute_batch(sql).map_err(storage)
    }

    pub async fn initialize(&self) -> Result<()> {
        self.engine.initialize().await
    }

    pub async fn insert<T: Collection>(&self, row: &T) -> Result<()> {
        let data = to_row(row)?;
        self.engine
            .write(vec![(T::NAME.into(), Mutation::Create { data })])
            .await
    }

    /// Change some fields of a record: `patch` is a JSON object of those fields.
    pub async fn update<T: Collection>(&self, id: &str, patch: Value) -> Result<()> {
        let Value::Object(data) = patch else {
            return Err(Error::Invalid("patch must be an object".into()));
        };
        self.engine
            .write(vec![(
                T::NAME.into(),
                Mutation::Update {
                    id: id.into(),
                    data,
                },
            )])
            .await
    }

    pub async fn delete<T: Collection>(&self, id: &str) -> Result<()> {
        self.engine
            .write(vec![(T::NAME.into(), Mutation::Delete { id: id.into() })])
            .await
    }

    pub async fn all<T: Collection>(&self) -> Result<Vec<T>> {
        let columns = T::COLUMNS
            .iter()
            .map(|c| format!("\"{c}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let rows = self
            .engine
            .query(
                &format!("SELECT {columns} FROM \"{}\" ORDER BY rowid", T::NAME),
                &[],
            )
            .await?;
        rows.into_iter()
            .map(|row| {
                serde_json::from_value(Value::Object(row))
                    .map_err(|e| Error::Invalid(e.to_string()))
            })
            .collect()
    }

    pub async fn pending_count(&self) -> Result<u64> {
        self.engine.pending_count().await
    }

    pub async fn sync(&self) -> Result<SyncReport> {
        self.engine.sync().await
    }
}

fn to_row<T: Serialize>(row: &T) -> Result<serde_json::Map<String, Value>> {
    match serde_json::to_value(row) {
        Ok(Value::Object(map)) => Ok(map),
        _ => Err(Error::Invalid(
            "a collection row must serialize to an object".into(),
        )),
    }
}

fn storage(e: rusqlite::Error) -> Error {
    Error::Storage(e.to_string())
}

/// `rusqlite` behind the core's [`Executor`]. One connection: the engine runs one
/// transaction at a time.
pub struct SqliteExecutor(Rc<rusqlite::Connection>);

impl SqliteExecutor {
    pub fn new(connection: Rc<rusqlite::Connection>) -> Self {
        SqliteExecutor(connection)
    }
}

pub struct SqliteTx(Rc<rusqlite::Connection>);

impl Executor for SqliteExecutor {
    type Tx = SqliteTx;

    fn dialect(&self) -> Dialect {
        Dialect::Sqlite
    }

    async fn begin(&self) -> Result<SqliteTx> {
        self.0.execute_batch("BEGIN IMMEDIATE").map_err(storage)?;
        Ok(SqliteTx(self.0.clone()))
    }
}

struct Param<'a>(&'a Value);

impl rusqlite::ToSql for Param<'_> {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        Ok(match self.0 {
            Value::Null => ToSqlOutput::from(rusqlite::types::Null),
            Value::Bool(b) => ToSqlOutput::from(*b as i64),
            Value::Number(n) => match n.as_i64() {
                Some(i) => ToSqlOutput::from(i),
                None => ToSqlOutput::from(n.as_f64().unwrap_or_default()),
            },
            Value::String(s) => ToSqlOutput::from(s.as_str()),
            other => ToSqlOutput::from(other.to_string()),
        })
    }
}

impl Transaction for SqliteTx {
    async fn exec(&mut self, sql: &str, params: &[Value]) -> Result<QueryResult> {
        let mut statement = self.0.prepare_cached(sql).map_err(storage)?;
        let columns: Vec<String> = statement
            .column_names()
            .iter()
            .map(|c| c.to_string())
            .collect();
        let mut rows = statement
            .query(rusqlite::params_from_iter(params.iter().map(Param)))
            .map_err(storage)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(storage)? {
            let values = (0..columns.len())
                .map(|i| {
                    Ok(match row.get_ref(i)? {
                        ValueRef::Null => Value::Null,
                        ValueRef::Integer(i) => i.into(),
                        ValueRef::Real(f) => f.into(),
                        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                        ValueRef::Blob(_) => Value::Null,
                    })
                })
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(storage)?;
            out.push(values);
        }
        Ok(QueryResult { columns, rows: out })
    }

    async fn commit(self) -> Result<()> {
        self.0.execute_batch("COMMIT").map_err(storage)
    }

    async fn rollback(self) -> Result<()> {
        self.0.execute_batch("ROLLBACK").map_err(storage)
    }
}

/// The sync server over HTTP: `POST /push` and `POST /pull` carry the Durable Object
/// protocol's message bodies. (The full crate keeps one WebSocket open, as the TS adapter does.)
pub struct HttpTransport {
    base_url: String,
}

impl HttpTransport {
    fn post<B: Serialize, R: DeserializeOwned>(&self, path: &str, body: &B) -> Result<R> {
        ureq::post(&format!("{}{path}", self.base_url))
            .send_json(body)
            .map_err(|e| Error::Transport(e.to_string()))?
            .into_json()
            .map_err(|e| Error::Transport(e.to_string()))
    }
}

impl Transport for HttpTransport {
    async fn push(&self, request: PushRequest) -> Result<PushReply> {
        self.post("/push", &request)
    }

    async fn pull(&self, request: PullRequest) -> Result<PullReply> {
        self.post("/pull", &request)
    }
}

pub struct SystemHost;

impl Host for SystemHost {
    fn now_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn random_id(&self) -> String {
        uuid::Uuid::new_v4().to_string()
    }
}
