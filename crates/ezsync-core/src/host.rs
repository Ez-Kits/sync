//! What the host supplies: SQL execution on the app's database. The engine builds every
//! statement itself, in the host's [`Dialect`].

use alloc::boxed::Box;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;
use core::future::Future;
use core::pin::Pin;

use crate::value::Value;

/// The SQL dialect of the host database.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dialect {
    /// SQLite (sql.js, SQLite WASM, wa-sqlite, rusqlite).
    Sqlite,
    /// PostgreSQL (PGlite).
    Postgres,
}

/// A statement parameter.
#[derive(Clone, Debug, PartialEq)]
pub enum Param {
    /// `NULL`.
    Null,
    /// An integer.
    Int(i64),
    /// Text.
    Text(String),
}

impl From<&str> for Param {
    fn from(text: &str) -> Param {
        Param::Text(text.into())
    }
}

impl From<i64> for Param {
    fn from(number: i64) -> Param {
        Param::Int(number)
    }
}

/// A result row: its columns in `SELECT` order. Integers come back as numbers, text as strings.
pub type Row = Vec<Value>;

/// A failure the host reports, such as a SQL error or a closed database.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostError(pub String);

impl fmt::Display for HostError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl From<&str> for HostError {
    fn from(message: &str) -> HostError {
        HostError(message.into())
    }
}

/// A boxed future, as host traits return them so the engine can hold them as trait objects.
pub type HostFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, HostError>> + 'a>>;

/// Runs SQL on the app's database, inside the transaction the engine is in when there is one.
/// Placeholders are `$1`, `$2`… in Postgres and `?1`, `?2`… in SQLite.
pub trait Executor {
    /// Run one statement and return its rows (none for a statement that returns none).
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>>;
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::ToString;

    #[test]
    fn params_and_errors() {
        assert_eq!(Param::from("a"), Param::Text("a".into()));
        assert_eq!(Param::from(3), Param::Int(3));
        assert_eq!(HostError::from("closed").to_string(), "closed");
    }
}
