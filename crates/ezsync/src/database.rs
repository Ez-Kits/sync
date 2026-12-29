//! Where a client keeps its data: SQLite of its own, or the app's database through a
//! [`DatabaseAdapter`]. Synced rows live in the app's typed tables, or as JSON documents in
//! `ez_sync_rows` for a collection without one. Either way a change to a row commits together
//! with the engine's `ez_sync_*` tables.

use std::cell::RefCell;
use std::future::Future;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};

use ezsync_core::engine::{Database, Transaction, TxBody};
use ezsync_core::host::{Executor, HostError, HostFuture, Param, Row};
use ezsync_core::{Event, KeyConfig, Op, PrimaryKey, Value};
use tokio::sync::Mutex;

use crate::sqlite::Sqlite;

/// Synced rows of collections without a table: one JSON document per record.
const ROWS_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS ez_sync_rows (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (collection, id))";

/// Above this, not every whole number has an `f64`.
const MAX_WHOLE: f64 = 9_007_199_254_740_992.0;

pub(crate) fn host_error(error: impl std::fmt::Display) -> HostError {
    HostError(error.to_string())
}

/// A value in SQLite.
#[derive(Clone, Debug, PartialEq)]
pub enum SqlValue {
    /// `NULL`.
    Null,
    /// A whole number.
    Integer(i64),
    /// Any other number.
    Real(f64),
    /// Text.
    Text(String),
}

/// One open transaction of the app's database. Placeholders are `?1`, `?2`… and a statement can
/// use one more than once.
pub trait DatabaseTransaction {
    /// Run a statement that returns no rows.
    fn execute<'a>(&'a self, sql: &'a str, arguments: &'a [SqlValue]) -> HostFuture<'a, ()>;
    /// Run a query and return its rows, each with its columns in `SELECT` order.
    fn query<'a>(
        &'a self,
        sql: &'a str,
        arguments: &'a [SqlValue],
    ) -> HostFuture<'a, Vec<Vec<SqlValue>>>;
}

/// What a [`DatabaseAdapter`] runs in a transaction. It may be run again when the database
/// retries the transaction.
pub type TransactionBody<'a> =
    Box<dyn FnMut(Rc<dyn DatabaseTransaction>) -> HostFuture<'a, ()> + 'a>;

/// Keeps a client's data in the app's own SQLite database, opened by another library. The
/// synced rows and the engine's `ez_sync_*` tables are then written through that library, so
/// what it offers to watch the database sees them. SQLite 3.24 or newer.
pub trait DatabaseAdapter {
    /// Run `body` in one transaction that can write: committed when it succeeds, rolled back
    /// when it fails or when the returned future is dropped. The client asks for one at a time.
    fn transaction<'a>(&'a self, body: TransactionBody<'a>) -> HostFuture<'a, ()>;
}

/// The table that holds a collection's rows: a column for each field to keep, named like the
/// field. Fields without a column are left out.
///
/// SQLite has no type for booleans, lists and objects. A column declared as `BOOLEAN` or `JSON`
/// is recognized; name the others with [`Table::boolean`] and [`Table::json`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Table {
    name: String,
    booleans: Vec<String>,
    json: Vec<String>,
}

impl Table {
    /// The table with this name.
    pub fn new(name: impl Into<String>) -> Table {
        Table {
            name: name.into(),
            ..Table::default()
        }
    }

    /// This column holds `0` or `1` for `false` or `true`.
    pub fn boolean(mut self, column: impl Into<String>) -> Table {
        self.booleans.push(column.into());
        self
    }

    /// This column holds a list or an object as JSON text.
    pub fn json(mut self, column: impl Into<String>) -> Table {
        self.json.push(column.into());
        self
    }
}

impl<S: Into<String>> From<S> for Table {
    fn from(name: S) -> Table {
        Table::new(name)
    }
}

/// How a column holds its values.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ColumnKind {
    /// As SQLite does.
    Plain,
    /// `0` or `1`.
    Boolean,
    /// JSON text.
    Json,
}

impl ColumnKind {
    /// The kind a declared type stands for.
    pub(crate) fn of(declared: &str) -> ColumnKind {
        let declared = declared.to_ascii_uppercase();
        match () {
            () if declared.contains("BOOL") => ColumnKind::Boolean,
            () if declared.contains("JSON") => ColumnKind::Json,
            () => ColumnKind::Plain,
        }
    }

    fn bind(self, value: &Value) -> SqlValue {
        match value {
            Value::Null => SqlValue::Null,
            value if self == ColumnKind::Json => SqlValue::Text(value.to_json()),
            Value::Bool(flag) => SqlValue::Integer((*flag).into()),
            Value::Number(number) if number.fract() == 0.0 && number.abs() < MAX_WHOLE => {
                SqlValue::Integer(*number as i64)
            }
            Value::Number(number) => SqlValue::Real(*number),
            Value::String(text) => SqlValue::Text(text.clone()),
            Value::Array(_) | Value::Object(_) => SqlValue::Text(value.to_json()),
        }
    }

    fn read(self, value: SqlValue) -> Result<Value, HostError> {
        Ok(match (self, value) {
            (_, SqlValue::Null) => Value::Null,
            (ColumnKind::Boolean, SqlValue::Integer(number)) => Value::Bool(number != 0),
            (ColumnKind::Json, SqlValue::Text(text)) => {
                Value::from_json(&text).map_err(host_error)?
            }
            (_, SqlValue::Integer(number)) => Value::Number(number as f64),
            (_, SqlValue::Real(number)) => Value::Number(number),
            (_, SqlValue::Text(text)) => Value::String(text),
        })
    }
}

fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

struct Column {
    name: String,
    kind: ColumnKind,
}

/// A [`Table`] as the database has it.
struct OpenTable {
    /// Quoted.
    name: String,
    columns: Vec<Column>,
}

impl OpenTable {
    async fn open(
        sql: &dyn DatabaseTransaction,
        table: &Table,
        keys: &KeyConfig,
    ) -> Result<OpenTable, HostError> {
        let fail = |message: String| {
            Err(HostError(format!(
                "ez_sync: the table \"{}\" of collection \"{}\" {message}",
                table.name, keys.collection
            )))
        };
        let name = quote(&table.name);
        let info = sql
            .query(&format!("PRAGMA table_info({name})"), &[])
            .await?;
        if info.is_empty() {
            return fail("does not exist; create it before opening the client".into());
        }
        let mut columns = Vec::with_capacity(info.len());
        // Each row: position, name, declared type, and more.
        for row in info {
            let [_, SqlValue::Text(name), SqlValue::Text(declared), ..] = row.as_slice() else {
                return fail("cannot be read".into());
            };
            let kind = match () {
                () if table.booleans.contains(name) => ColumnKind::Boolean,
                () if table.json.contains(name) => ColumnKind::Json,
                () => ColumnKind::of(declared),
            };
            columns.push(Column {
                name: name.clone(),
                kind,
            });
        }
        let keys = keys.fields().map_err(host_error)?.into_iter();
        let named = table.booleans.iter().chain(&table.json).map(String::as_str);
        for field in keys.chain(named) {
            if !columns.iter().any(|column| column.name == field) {
                return fail(format!("has no column \"{field}\""));
            }
        }
        Ok(OpenTable { name, columns })
    }

    /// The `WHERE` clause that finds the record with this key, its first placeholder being
    /// `first`, and its arguments.
    fn matches(
        &self,
        keys: &KeyConfig,
        key: &Value,
        first: usize,
    ) -> Result<(String, Vec<SqlValue>), HostError> {
        // Refuses a key with a missing value, which would match nothing.
        keys.record_id(Some(key)).map_err(host_error)?;
        let mut clauses = Vec::new();
        let mut arguments = Vec::new();
        for (field, value) in keys.key_entries(key).map_err(host_error)? {
            clauses.push(format!("{} = ?{}", quote(&field), first + clauses.len()));
            arguments.push(value.map_or(SqlValue::Null, |value| ColumnKind::Plain.bind(value)));
        }
        Ok((clauses.join(" AND "), arguments))
    }

    fn select(&self, rest: &str) -> String {
        let columns: Vec<String> = self.columns.iter().map(|c| quote(&c.name)).collect();
        format!("SELECT {} FROM {} {rest}", columns.join(", "), self.name)
    }

    fn row(&self, cells: Vec<SqlValue>) -> Result<Value, HostError> {
        let fields = self.columns.iter().zip(cells);
        Ok(Value::Object(
            fields
                .map(|(column, cell)| Ok((column.name.as_str(), column.kind.read(cell)?)))
                .collect::<Result<_, HostError>>()?,
        ))
    }

    async fn apply(
        &self,
        sql: &dyn DatabaseTransaction,
        keys: &KeyConfig,
        op: &Op,
    ) -> Result<(), HostError> {
        let data = match op {
            Op::Delete(key) => {
                let (matches, arguments) = self.matches(keys, key, 1)?;
                let statement = format!("DELETE FROM {} WHERE {matches}", self.name);
                return sql.execute(&statement, &arguments).await;
            }
            Op::Create(data) | Op::Update(data) => fields_of(data)?,
        };
        let key = keys.key_of(data).map_err(host_error)?.unwrap_or_default();
        let (names, mut arguments): (Vec<String>, Vec<SqlValue>) = self
            .columns
            .iter()
            .filter_map(|column| {
                let value = data.get(&column.name)?;
                Some((quote(&column.name), column.kind.bind(value)))
            })
            .unzip();
        // Not an upsert: SQLite checks `NOT NULL` first, so that would refuse to update some
        // fields of a row that has all the others.
        let (matches, key_arguments) = self.matches(keys, &key, 1)?;
        let found = format!("SELECT 1 FROM {} WHERE {matches}", self.name);
        let statement = if sql.query(&found, &key_arguments).await?.is_empty() {
            let places: Vec<String> = (1..=names.len()).map(|n| format!("?{n}")).collect();
            format!(
                "INSERT INTO {} ({}) VALUES ({})",
                self.name,
                names.join(", "),
                places.join(", ")
            )
        } else {
            let fields = names.iter().enumerate();
            let fields: Vec<String> = fields
                .map(|(index, name)| format!("{name} = ?{}", index + 1))
                .collect();
            let (matches, key_arguments) = self.matches(keys, &key, names.len() + 1)?;
            arguments.extend(key_arguments);
            format!(
                "UPDATE {} SET {} WHERE {matches}",
                self.name,
                fields.join(", ")
            )
        };
        sql.execute(&statement, &arguments).await
    }

    async fn get(
        &self,
        sql: &dyn DatabaseTransaction,
        keys: &KeyConfig,
        key: &Value,
    ) -> Result<Option<Value>, HostError> {
        let (matches, arguments) = self.matches(keys, key, 1)?;
        let statement = self.select(&format!("WHERE {matches}"));
        let rows = sql.query(&statement, &arguments).await?;
        rows.into_iter().next().map(|row| self.row(row)).transpose()
    }

    async fn all(
        &self,
        sql: &dyn DatabaseTransaction,
        keys: &KeyConfig,
    ) -> Result<Vec<Value>, HostError> {
        let order: Vec<String> = keys
            .fields()
            .map_err(host_error)?
            .into_iter()
            .map(quote)
            .collect();
        let statement = self.select(&format!("ORDER BY {}", order.join(", ")));
        let rows = sql.query(&statement, &[]).await?;
        rows.into_iter().map(|row| self.row(row)).collect()
    }
}

fn fields_of(data: &Value) -> Result<&ezsync_core::Map, HostError> {
    data.as_object()
        .ok_or_else(|| "ez_sync: a change's data must be an object".into())
}

/// The rows of collections without a table, in `ez_sync_rows`.
mod documents {
    use super::*;

    fn read(row: &[SqlValue]) -> Result<Value, HostError> {
        match row {
            [SqlValue::Text(text)] => Value::from_json(text).map_err(host_error),
            _ => Err("ez_sync: unreadable row in ez_sync_rows".into()),
        }
    }

    /// Upsert by primary key, merging the fields into the stored row, or delete.
    pub(super) async fn apply(
        sql: &dyn DatabaseTransaction,
        keys: &KeyConfig,
        op: &Op,
    ) -> Result<(), HostError> {
        let id = |key: Option<&Value>| keys.record_id(key).map(SqlValue::Text).map_err(host_error);
        let collection = SqlValue::Text(keys.collection.clone());
        let data = match op {
            Op::Delete(key) => {
                let statement = "DELETE FROM ez_sync_rows WHERE collection = ?1 AND id = ?2";
                return sql.execute(statement, &[collection, id(Some(key))?]).await;
            }
            Op::Create(data) | Op::Update(data) => data,
        };
        let fields = fields_of(data)?;
        let key = keys.key_of(fields).map_err(host_error)?.unwrap_or_default();
        let row = match get(sql, keys, &key).await? {
            Some(Value::Object(stored)) => Value::Object(stored.spread(fields)),
            _ => data.clone(),
        };
        sql.execute(
            "INSERT INTO ez_sync_rows (collection, id, data) VALUES (?1, ?2, ?3) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data",
            &[collection, id(Some(&key))?, SqlValue::Text(row.to_json())],
        )
        .await
    }

    pub(super) async fn get(
        sql: &dyn DatabaseTransaction,
        keys: &KeyConfig,
        key: &Value,
    ) -> Result<Option<Value>, HostError> {
        let id = keys.record_id(Some(key)).map_err(host_error)?;
        let arguments = [SqlValue::Text(keys.collection.clone()), SqlValue::Text(id)];
        let rows = sql
            .query(
                "SELECT data FROM ez_sync_rows WHERE collection = ?1 AND id = ?2",
                &arguments,
            )
            .await?;
        rows.first().map(|row| read(row)).transpose()
    }

    /// Every row, in record id order.
    pub(super) async fn all(
        sql: &dyn DatabaseTransaction,
        keys: &KeyConfig,
    ) -> Result<Vec<Value>, HostError> {
        let rows = sql
            .query(
                "SELECT data FROM ez_sync_rows WHERE collection = ?1 ORDER BY id",
                &[SqlValue::Text(keys.collection.clone())],
            )
            .await?;
        rows.iter().map(|row| read(row)).collect()
    }
}

struct Stored {
    keys: KeyConfig,
    /// None for JSON documents.
    table: Option<OpenTable>,
}

/// Every collection's rows.
struct Rows(Vec<Stored>);

impl Rows {
    /// Find the tables, and move the rows a collection has from before it got its table there.
    async fn open(
        sql: &dyn DatabaseTransaction,
        collections: &[(KeyConfig, Option<Table>)],
    ) -> Result<Rows, HostError> {
        if collections.iter().any(|(_, table)| table.is_none()) {
            sql.execute(ROWS_SCHEMA, &[]).await?;
        }
        let documents = sql
            .query(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ez_sync_rows'",
                &[],
            )
            .await?;
        let mut rows = Vec::with_capacity(collections.len());
        for (keys, table) in collections {
            let table = match table {
                Some(table) => Some(OpenTable::open(sql, table, keys).await?),
                None => None,
            };
            if let (Some(table), false) = (&table, documents.is_empty()) {
                for row in documents::all(sql, keys).await? {
                    table.apply(sql, keys, &Op::Create(row)).await?;
                }
                sql.execute(
                    "DELETE FROM ez_sync_rows WHERE collection = ?1",
                    &[SqlValue::Text(keys.collection.clone())],
                )
                .await?;
            }
            rows.push(Stored {
                keys: keys.clone(),
                table,
            });
        }
        Ok(Rows(rows))
    }

    fn find(&self, collection: &str) -> Result<&Stored, HostError> {
        self.0
            .iter()
            .find(|stored| stored.keys.collection == collection)
            .ok_or_else(|| {
                HostError(format!(
                    "ez_sync: \"{collection}\" is not a collection of this client"
                ))
            })
    }

    async fn apply(&self, sql: &dyn DatabaseTransaction, event: &Event) -> Result<(), HostError> {
        let Stored { keys, table } = self.find(&event.collection)?;
        match table {
            Some(table) => table.apply(sql, keys, &event.op).await,
            None => documents::apply(sql, keys, &event.op).await,
        }
    }

    async fn get(
        &self,
        sql: &dyn DatabaseTransaction,
        collection: &str,
        key: &Value,
    ) -> Result<Option<Value>, HostError> {
        let Stored { keys, table } = self.find(collection)?;
        match table {
            Some(table) => table.get(sql, keys, key).await,
            None => documents::get(sql, keys, key).await,
        }
    }

    async fn all(
        &self,
        sql: &dyn DatabaseTransaction,
        collection: &str,
    ) -> Result<Vec<Value>, HostError> {
        let Stored { keys, table } = self.find(collection)?;
        match table {
            Some(table) => table.all(sql, keys).await,
            None => documents::all(sql, keys).await,
        }
    }
}

/// The database that holds everything.
#[derive(Clone)]
pub(crate) enum Connection {
    /// The client's own, whose statements never wait.
    Own(Rc<Sqlite>),
    /// The app's.
    App(Rc<dyn DatabaseAdapter>),
}

impl Connection {
    fn adapter(&self) -> &dyn DatabaseAdapter {
        match self {
            Connection::Own(sqlite) => sqlite,
            Connection::App(adapter) => adapter.as_ref(),
        }
    }

    /// Run `read` in a transaction of its own and return what it found.
    async fn in_transaction<'a, T: 'a>(
        &'a self,
        read: impl Fn(Rc<dyn DatabaseTransaction>) -> HostFuture<'a, T> + 'a,
    ) -> Result<T, HostError> {
        let result = Rc::new(RefCell::new(None));
        let slot = result.clone();
        let body: TransactionBody<'a> = Box::new(move |sql| {
            let (read, slot) = (read(sql), slot.clone());
            Box::pin(async move {
                *slot.borrow_mut() = Some(read.await?);
                Ok(())
            })
        });
        self.adapter().transaction(body).await?;
        let result = result.borrow_mut().take();
        result.ok_or_else(|| "ez_sync: the database adapter did not run the transaction".into())
    }
}

/// The result of a future that never waits, as those on the client's own database.
fn now<T>(future: impl Future<Output = Result<T, HostError>>) -> Result<T, HostError> {
    let mut context = Context::from_waker(Waker::noop());
    match std::pin::pin!(future).poll(&mut context) {
        Poll::Ready(result) => result,
        Poll::Pending => Err("ez_sync: the database is busy".into()),
    }
}

struct Inner {
    connection: Connection,
    /// Transactions run one at a time.
    gate: Mutex<()>,
    rows: Rc<Rows>,
    keys: Vec<KeyConfig>,
}

/// The database the engine and the client get.
#[derive(Clone)]
pub(crate) struct Db(Rc<Inner>);

impl Db {
    pub(crate) async fn open(
        connection: Connection,
        collections: Vec<(KeyConfig, Option<Table>)>,
    ) -> Result<Db, HostError> {
        let collections = Rc::new(collections);
        let rows = {
            let collections = collections.clone();
            let open = move |sql: Rc<dyn DatabaseTransaction>| -> HostFuture<'_, Rows> {
                let collections = collections.clone();
                Box::pin(async move { Rows::open(sql.as_ref(), &collections).await })
            };
            connection.in_transaction(open).await?
        };
        Ok(Db(Rc::new(Inner {
            connection,
            gate: Mutex::new(()),
            rows: Rc::new(rows),
            keys: collections.iter().map(|(keys, _)| keys.clone()).collect(),
        })))
    }

    /// The primary key of `collection`; `id` for one the client was not given.
    pub(crate) fn key_config(&self, collection: &str) -> KeyConfig {
        self.0
            .keys
            .iter()
            .find(|config| config.collection == collection)
            .cloned()
            .unwrap_or_else(|| KeyConfig::new(collection, PrimaryKey::default()))
    }

    /// The client's own database, for what cannot wait or needs more than an adapter has.
    pub(crate) fn own(&self) -> Result<&Rc<Sqlite>, HostError> {
        match &self.0.connection {
            Connection::Own(sqlite) => Ok(sqlite),
            Connection::App(_) => Err(
                "ez_sync: this client uses the app's database; read it with the app's database library"
                    .into(),
            ),
        }
    }

    /// A record's row, from the client's own database.
    pub(crate) fn row_now(
        &self,
        collection: &str,
        key: &Value,
    ) -> Result<Option<Value>, HostError> {
        now(self.0.rows.get(self.own()?, collection, key))
    }

    /// Every row of a collection, from the client's own database.
    pub(crate) fn rows_now(&self, collection: &str) -> Result<Vec<Value>, HostError> {
        now(self.0.rows.all(self.own()?, collection))
    }

    /// A record's row.
    pub(crate) async fn row(
        &self,
        collection: &str,
        key: &Value,
    ) -> Result<Option<Value>, HostError> {
        let _open = self.0.gate.lock().await;
        let read = |sql: Rc<dyn DatabaseTransaction>| -> HostFuture<'_, _> {
            Box::pin(async move { self.0.rows.get(sql.as_ref(), collection, key).await })
        };
        self.0.connection.in_transaction(read).await
    }

    /// Every row of a collection.
    pub(crate) async fn rows(&self, collection: &str) -> Result<Vec<Value>, HostError> {
        let _open = self.0.gate.lock().await;
        let read = |sql: Rc<dyn DatabaseTransaction>| -> HostFuture<'_, _> {
            Box::pin(async move { self.0.rows.all(sql.as_ref(), collection).await })
        };
        self.0.connection.in_transaction(read).await
    }
}

/// Run a statement of the engine, which does not say whether it returns rows.
async fn run(
    sql: &dyn DatabaseTransaction,
    statement: &str,
    params: &[Param],
) -> Result<Vec<Row>, HostError> {
    let arguments: Vec<SqlValue> = params
        .iter()
        .map(|param| match param {
            Param::Null => SqlValue::Null,
            Param::Int(number) => SqlValue::Integer(*number),
            Param::Text(text) => SqlValue::Text(text.clone()),
        })
        .collect();
    if !statement.starts_with("SELECT") {
        sql.execute(statement, &arguments).await?;
        return Ok(Vec::new());
    }
    let rows = sql.query(statement, &arguments).await?;
    rows.into_iter()
        .map(|row| {
            let cells = row.into_iter();
            cells.map(|cell| ColumnKind::Plain.read(cell)).collect()
        })
        .collect()
}

impl Executor for Db {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(async move {
            let _open = self.0.gate.lock().await;
            if let Connection::Own(sqlite) = &self.0.connection {
                return run(sqlite, sql, params).await;
            }
            let statement = move |tx: Rc<dyn DatabaseTransaction>| -> HostFuture<'a, _> {
                Box::pin(async move { run(tx.as_ref(), sql, params).await })
            };
            self.0.connection.in_transaction(statement).await
        })
    }
}

impl Database for Db {
    fn sql(&self) -> &dyn Executor {
        self
    }

    fn transaction<'a>(&'a self, mut body: TxBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async move {
            let _open = self.0.gate.lock().await;
            let body: TransactionBody<'a> = Box::new(move |sql| {
                let rows = self.0.rows.clone();
                body(Rc::new(Tx { sql, rows }))
            });
            self.0.connection.adapter().transaction(body).await
        })
    }
}

/// Statements inside the open transaction.
struct Tx {
    sql: Rc<dyn DatabaseTransaction>,
    rows: Rc<Rows>,
}

impl Executor for Tx {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(run(self.sql.as_ref(), sql, params))
    }
}

impl Transaction for Tx {
    fn sql(&self) -> &dyn Executor {
        self
    }

    fn apply<'a>(&'a self, event: &'a Event) -> HostFuture<'a, ()> {
        Box::pin(self.rows.apply(self.sql.as_ref(), event))
    }

    fn get<'a>(&'a self, collection: &'a str, key: &'a Value) -> HostFuture<'a, Option<Value>> {
        Box::pin(self.rows.get(self.sql.as_ref(), collection, key))
    }
}
