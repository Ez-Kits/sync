//! The app's SQLite database through rusqlite: the core's `ez_sync_*` tables and the synced
//! rows, kept as JSON documents in `ez_sync_rows`.

use std::rc::Rc;

use ezsync_core::engine::{Database, Transaction, TxBody};
use ezsync_core::host::{Executor, HostError, HostFuture, Param, Row};
use ezsync_core::{Event, KeyConfig, Op, PrimaryKey, Value};
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::Connection;
use tokio::sync::Mutex;

/// Where synced rows live: one JSON document per record.
pub(crate) const ROWS_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS ez_sync_rows (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (collection, id))";

fn host_error(error: impl std::fmt::Display) -> HostError {
    HostError(error.to_string())
}

/// One connection, used by one transaction at a time.
pub(crate) struct Sqlite {
    conn: Connection,
    gate: Mutex<()>,
    keys: Vec<KeyConfig>,
}

impl Sqlite {
    pub(crate) fn new(conn: Connection, keys: Vec<KeyConfig>) -> Sqlite {
        Sqlite {
            conn,
            gate: Mutex::new(()),
            keys,
        }
    }

    /// The primary key of `collection`; `id` for one the client was not given.
    pub(crate) fn key_config(&self, collection: &str) -> KeyConfig {
        self.keys
            .iter()
            .find(|config| config.collection == collection)
            .cloned()
            .unwrap_or_else(|| KeyConfig::new(collection, PrimaryKey::default()))
    }

    pub(crate) fn run(&self, sql: &str, params: &[Param]) -> Result<Vec<Row>, HostError> {
        let mut statement = self.conn.prepare_cached(sql).map_err(host_error)?;
        let columns = statement.column_count();
        let params = params.iter().map(|param| match param {
            Param::Null => SqlValue::Null,
            Param::Int(number) => SqlValue::Integer(*number),
            Param::Text(text) => SqlValue::Text(text.clone()),
        });
        let mut rows = statement
            .query(rusqlite::params_from_iter(params))
            .map_err(host_error)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(host_error)? {
            let mut cells = Vec::with_capacity(columns);
            for index in 0..columns {
                cells.push(match row.get_ref(index).map_err(host_error)? {
                    ValueRef::Integer(number) => Value::Number(number as f64),
                    ValueRef::Real(number) => Value::Number(number),
                    ValueRef::Text(text) => {
                        Value::String(String::from_utf8_lossy(text).into_owned())
                    }
                    ValueRef::Null | ValueRef::Blob(_) => Value::Null,
                });
            }
            out.push(cells);
        }
        Ok(out)
    }

    fn exec(&self, sql: &str) -> Result<(), HostError> {
        self.conn.execute_batch(sql).map_err(host_error)
    }

    /// A record's row.
    pub(crate) fn row(
        &self,
        collection: &str,
        record_id: &str,
    ) -> Result<Option<Value>, HostError> {
        let rows = self.run(
            "SELECT data FROM ez_sync_rows WHERE collection = ?1 AND id = ?2",
            &[collection.into(), record_id.into()],
        )?;
        rows.first()
            .map(|row| match &row[0] {
                Value::String(text) => Value::from_json(text).map_err(host_error),
                _ => Err(HostError("ez_sync: unreadable row in ez_sync_rows".into())),
            })
            .transpose()
    }

    /// Every row of a collection, in record id order.
    pub(crate) fn rows(&self, collection: &str) -> Result<Vec<Value>, HostError> {
        self.run(
            "SELECT data FROM ez_sync_rows WHERE collection = ?1 ORDER BY id",
            &[collection.into()],
        )?
        .iter()
        .map(|row| match &row[0] {
            Value::String(text) => Value::from_json(text).map_err(host_error),
            _ => Err(HostError("ez_sync: unreadable row in ez_sync_rows".into())),
        })
        .collect()
    }

    /// Apply a change to the synced rows: upsert by primary key (merging the fields into the
    /// stored row), or delete.
    pub(crate) fn apply(&self, event: &Event) -> Result<(), HostError> {
        let keys = self.key_config(&event.collection);
        match &event.op {
            Op::Delete(key) => {
                let record_id = keys.record_id(Some(key)).map_err(host_error)?;
                self.run(
                    "DELETE FROM ez_sync_rows WHERE collection = ?1 AND id = ?2",
                    &[event.collection.as_str().into(), Param::Text(record_id)],
                )?;
            }
            Op::Create(data) | Op::Update(data) => {
                let Some(fields) = data.as_object() else {
                    return Err("ez_sync: a change's data must be an object".into());
                };
                let key = keys.key_of(fields).map_err(host_error)?;
                let record_id = keys.record_id(key.as_ref()).map_err(host_error)?;
                let row = match self.row(&event.collection, &record_id)? {
                    Some(Value::Object(stored)) => Value::Object(stored.spread(fields)),
                    _ => data.clone(),
                };
                self.run(
                    "INSERT INTO ez_sync_rows (collection, id, data) VALUES (?1, ?2, ?3) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data",
                    &[
                        event.collection.as_str().into(),
                        Param::Text(record_id),
                        Param::Text(row.to_json()),
                    ],
                )?;
            }
        }
        Ok(())
    }
}

/// The database the engine gets: statements outside a transaction wait for the open one.
#[derive(Clone)]
pub(crate) struct Db(pub(crate) Rc<Sqlite>);

impl Executor for Db {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(async move {
            let _open = self.0.gate.lock().await;
            self.0.run(sql, params)
        })
    }
}

/// Rolls back a transaction that did not finish, such as one whose future was dropped.
struct Open<'a> {
    db: &'a Sqlite,
    done: bool,
}

impl Drop for Open<'_> {
    fn drop(&mut self) {
        if !self.done {
            let _ = self.db.exec("ROLLBACK");
        }
    }
}

impl Database for Db {
    fn sql(&self) -> &dyn Executor {
        self
    }

    fn transaction<'a>(&'a self, mut body: TxBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async move {
            let _open = self.0.gate.lock().await;
            self.0.exec("BEGIN IMMEDIATE")?;
            let mut open = Open {
                db: &self.0,
                done: false,
            };
            body(Rc::new(Tx(self.0.clone()))).await?;
            self.0.exec("COMMIT")?;
            open.done = true;
            Ok(())
        })
    }
}

/// Statements inside the open transaction.
struct Tx(Rc<Sqlite>);

impl Executor for Tx {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(async move { self.0.run(sql, params) })
    }
}

impl Transaction for Tx {
    fn sql(&self) -> &dyn Executor {
        self
    }

    fn apply<'a>(&'a self, event: &'a Event) -> HostFuture<'a, ()> {
        Box::pin(async move { self.0.apply(event) })
    }

    fn get<'a>(&'a self, collection: &'a str, key: &'a Value) -> HostFuture<'a, Option<Value>> {
        Box::pin(async move {
            let record_id = self
                .0
                .key_config(collection)
                .record_id(Some(key))
                .map_err(host_error)?;
            self.0.row(collection, &record_id)
        })
    }
}
