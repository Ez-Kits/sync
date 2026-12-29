//! The client's own SQLite database, through rusqlite.

use std::rc::Rc;

use ezsync_core::host::{HostError, HostFuture};
use rusqlite::types::{Value as Cell, ValueRef};
use rusqlite::Connection;

use crate::database::{
    host_error, ColumnKind, DatabaseAdapter, DatabaseTransaction, SqlValue, TransactionBody,
};

/// Where the app's tables stand: how many of its migrations ran.
const MIGRATIONS_SCHEMA: &str =
    "CREATE TABLE IF NOT EXISTS ez_sync_migrations (count INTEGER NOT NULL)";

/// What [`crate::Client::query_rows`] found.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct QueryRows {
    /// The names of the columns, in `SELECT` order. Two can have the same name.
    pub columns: Vec<String>,
    /// The rows, each with its values in the order of the columns.
    pub rows: Vec<Vec<serde_json::Value>>,
}

/// One connection. The client runs one transaction at a time on it.
pub(crate) struct Sqlite(Connection);

impl Sqlite {
    pub(crate) fn new(connection: Connection) -> Sqlite {
        Sqlite(connection)
    }

    /// Run the app's migrations that did not run yet, each in a transaction.
    pub(crate) fn migrate(&self, migrations: &[String]) -> Result<(), HostError> {
        if migrations.is_empty() {
            return Ok(());
        }
        self.batch(MIGRATIONS_SCHEMA)?;
        let done: usize = self
            .0
            .query_row("SELECT max(count) FROM ez_sync_migrations", (), |row| {
                row.get::<_, Option<usize>>(0)
            })
            .map_err(host_error)?
            .unwrap_or_default();
        if done > migrations.len() {
            return Err(HostError(format!(
                "ez_sync: the database had {done} migrations, and the app has only {} now. Add migrations at the end, and never remove one",
                migrations.len()
            )));
        }
        for (index, migration) in migrations.iter().enumerate().skip(done) {
            let count = index + 1;
            let open = Open::begin(self)?;
            self.batch(migration)
                .and_then(|()| {
                    self.batch(&format!(
                        "DELETE FROM ez_sync_migrations; INSERT INTO ez_sync_migrations VALUES ({count})"
                    ))
                })
                .map_err(|error| HostError(format!("ez_sync: migration {count}: {error}")))?;
            open.commit()?;
        }
        Ok(())
    }

    /// Run a query of the app, which must not write: that would not sync.
    pub(crate) fn read(
        &self,
        sql: &str,
        arguments: &[serde_json::Value],
    ) -> Result<QueryRows, HostError> {
        let mut statement = self.0.prepare_cached(sql).map_err(host_error)?;
        if !statement.readonly() {
            return Err("ez_sync: a query can only read; write with the client's insert, update and delete, so that the change syncs".into());
        }
        let (columns, kinds): (Vec<String>, Vec<ColumnKind>) = statement
            .columns()
            .iter()
            .map(|column| {
                let kind = column.decl_type().map_or(ColumnKind::Plain, ColumnKind::of);
                (column.name().to_owned(), kind)
            })
            .unzip();
        let arguments = arguments.iter().map(argument);
        let mut found = statement
            .query(rusqlite::params_from_iter(arguments))
            .map_err(host_error)?;
        let mut rows = Vec::new();
        while let Some(row) = found.next().map_err(host_error)? {
            let cells = kinds.iter().enumerate().map(|(index, kind)| {
                let cell = row.get_ref(index).map_err(host_error)?;
                json(cell, *kind).ok_or_else(|| {
                    HostError(format!(
                        "ez_sync: column \"{}\" has a BLOB; select it as text, such as with hex()",
                        columns[index]
                    ))
                })
            });
            rows.push(cells.collect::<Result<_, _>>()?);
        }
        Ok(QueryRows { columns, rows })
    }

    fn batch(&self, sql: &str) -> Result<(), HostError> {
        self.0.execute_batch(sql).map_err(host_error)
    }

    fn select(&self, sql: &str, arguments: &[SqlValue]) -> Result<Vec<Vec<SqlValue>>, HostError> {
        let mut statement = self.0.prepare_cached(sql).map_err(host_error)?;
        let columns = statement.column_count();
        let mut found = statement
            .query(rusqlite::params_from_iter(arguments.iter().map(cell)))
            .map_err(host_error)?;
        let mut rows = Vec::new();
        while let Some(row) = found.next().map_err(host_error)? {
            let mut cells = Vec::with_capacity(columns);
            for index in 0..columns {
                cells.push(match row.get_ref(index).map_err(host_error)? {
                    ValueRef::Integer(number) => SqlValue::Integer(number),
                    ValueRef::Real(number) => SqlValue::Real(number),
                    ValueRef::Text(text) => {
                        SqlValue::Text(String::from_utf8_lossy(text).into_owned())
                    }
                    ValueRef::Null | ValueRef::Blob(_) => SqlValue::Null,
                });
            }
            rows.push(cells);
        }
        Ok(rows)
    }

    /// 16 random bytes as 32 hexadecimal digits.
    pub(crate) fn random_hex(&self) -> Result<String, HostError> {
        self.0
            .query_row("SELECT lower(hex(randomblob(16)))", (), |row| row.get(0))
            .map_err(host_error)
    }
}

fn cell(value: &SqlValue) -> Cell {
    match value {
        SqlValue::Null => Cell::Null,
        SqlValue::Integer(number) => Cell::Integer(*number),
        SqlValue::Real(number) => Cell::Real(*number),
        SqlValue::Text(text) => Cell::Text(text.clone()),
    }
}

/// A query's argument: lists and objects as the JSON text a `JSON` column holds.
fn argument(value: &serde_json::Value) -> Cell {
    match value {
        serde_json::Value::Null => Cell::Null,
        serde_json::Value::Bool(flag) => Cell::Integer((*flag).into()),
        serde_json::Value::Number(number) => match (number.as_i64(), number.as_f64()) {
            (Some(number), _) => Cell::Integer(number),
            (None, number) => number.map_or(Cell::Null, Cell::Real),
        },
        serde_json::Value::String(text) => Cell::Text(text.clone()),
        value => Cell::Text(value.to_string()),
    }
}

/// A value of a query's result, whole numbers exactly; none for a `BLOB`.
fn json(cell: ValueRef<'_>, kind: ColumnKind) -> Option<serde_json::Value> {
    Some(match cell {
        ValueRef::Null => serde_json::Value::Null,
        ValueRef::Integer(number) if kind == ColumnKind::Boolean => (number != 0).into(),
        ValueRef::Integer(number) => number.into(),
        ValueRef::Real(number) => number.into(),
        ValueRef::Text(text) => {
            let text = String::from_utf8_lossy(text);
            let parsed = match kind {
                ColumnKind::Json => serde_json::from_str(&text).ok(),
                _ => None,
            };
            parsed.unwrap_or_else(|| text.into_owned().into())
        }
        ValueRef::Blob(_) => return None,
    })
}

/// Rolls back a transaction that did not commit, such as one whose future was dropped.
struct Open<'a>(Option<&'a Sqlite>);

impl Open<'_> {
    fn begin(sqlite: &Sqlite) -> Result<Open<'_>, HostError> {
        sqlite.batch("BEGIN IMMEDIATE")?;
        Ok(Open(Some(sqlite)))
    }

    fn commit(mut self) -> Result<(), HostError> {
        if let Some(sqlite) = self.0 {
            sqlite.batch("COMMIT")?;
        }
        self.0 = None;
        Ok(())
    }
}

impl Drop for Open<'_> {
    fn drop(&mut self) {
        if let Some(sqlite) = self.0 {
            let _ = sqlite.batch("ROLLBACK");
        }
    }
}

impl DatabaseTransaction for Rc<Sqlite> {
    fn execute<'a>(&'a self, sql: &'a str, arguments: &'a [SqlValue]) -> HostFuture<'a, ()> {
        Box::pin(async move { self.select(sql, arguments).map(drop) })
    }

    fn query<'a>(
        &'a self,
        sql: &'a str,
        arguments: &'a [SqlValue],
    ) -> HostFuture<'a, Vec<Vec<SqlValue>>> {
        Box::pin(async move { self.select(sql, arguments) })
    }
}

impl DatabaseAdapter for Rc<Sqlite> {
    fn transaction<'a>(&'a self, mut body: TransactionBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async move {
            let open = Open::begin(self)?;
            body(Rc::new(self.clone())).await?;
            open.commit()
        })
    }
}
