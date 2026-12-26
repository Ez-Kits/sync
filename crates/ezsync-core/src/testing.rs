//! Test hosts: SQLite through rusqlite, and a recorder for the SQL of other dialects.

extern crate std;

use alloc::string::String;
use alloc::vec::Vec;
use core::cell::RefCell;
use core::future::Future;
use core::pin::pin;
use core::task::{Context, Poll, Waker};

use crate::host::{Executor, HostError, HostFuture, Param, Row};
use crate::value::Value;
use alloc::boxed::Box;

/// Run a future whose host calls complete at once.
pub fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let mut context = Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(output) = future.as_mut().poll(&mut context) {
            return output;
        }
    }
}

/// An in-memory SQLite database.
pub struct Sqlite(pub rusqlite::Connection);

impl Sqlite {
    /// Binding at most 100 parameters a statement, like SQLite in Durable Objects.
    pub fn new() -> Sqlite {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.set_limit(rusqlite::limits::Limit::SQLITE_LIMIT_VARIABLE_NUMBER, 100);
        Sqlite(db)
    }
}

fn sqlite_param(param: &Param) -> rusqlite::types::Value {
    match param {
        Param::Null => rusqlite::types::Value::Null,
        Param::Int(number) => rusqlite::types::Value::Integer(*number),
        Param::Text(text) => rusqlite::types::Value::Text(text.clone()),
    }
}

fn sqlite_value(value: rusqlite::types::ValueRef<'_>) -> Value {
    match value {
        rusqlite::types::ValueRef::Integer(number) => Value::Number(number as f64),
        rusqlite::types::ValueRef::Real(number) => Value::Number(number),
        rusqlite::types::ValueRef::Text(text) => {
            Value::String(String::from_utf8_lossy(text).into_owned())
        }
        _ => Value::Null,
    }
}

impl Executor for Sqlite {
    /// SQL errors fail the test.
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(async move { Ok(self.rows(sql, params)) })
    }
}

impl Sqlite {
    fn rows(&self, sql: &str, params: &[Param]) -> Vec<Row> {
        let mut statement = self.0.prepare(sql).unwrap();
        let columns = statement.column_count();
        let params: Vec<_> = params.iter().map(sqlite_param).collect();
        let mut rows = statement.query(rusqlite::params_from_iter(params)).unwrap();
        let mut out = Vec::new();
        while let Some(row) = rows.next().unwrap() {
            out.push(
                (0..columns)
                    .map(|index| sqlite_value(row.get_ref_unwrap(index)))
                    .collect(),
            );
        }
        out
    }
}

/// Records each statement and answers with the scripted rows, then none.
#[derive(Default)]
pub struct Recorder {
    pub statements: RefCell<Vec<(String, Vec<Param>)>>,
    pub answers: RefCell<Vec<Result<Vec<Row>, HostError>>>,
}

impl Recorder {
    pub fn answering(answers: Vec<Result<Vec<Row>, HostError>>) -> Recorder {
        Recorder {
            statements: RefCell::default(),
            answers: RefCell::new(answers),
        }
    }

    pub fn sql(&self) -> Vec<String> {
        self.statements
            .borrow()
            .iter()
            .map(|(sql, _)| sql.clone())
            .collect()
    }
}

impl Executor for Recorder {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(async move { self.answer(sql, params) })
    }
}

impl Recorder {
    fn answer(&self, sql: &str, params: &[Param]) -> Result<Vec<Row>, HostError> {
        self.statements
            .borrow_mut()
            .push((sql.into(), params.to_vec()));
        let mut answers = self.answers.borrow_mut();
        if answers.is_empty() {
            return Ok(Vec::new());
        }
        answers.remove(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    #[test]
    fn sqlite_values_and_params() {
        let rows =
            block_on(Sqlite::new().query("SELECT 1.5, ?1, x'00', 'é'", &[Param::Null])).unwrap();
        assert_eq!(
            rows,
            [vec![1.5.into(), Value::Null, Value::Null, "é".into()]]
        );
    }

    #[test]
    fn block_on_polls_until_ready() {
        let mut polled = false;
        let ready = core::future::poll_fn(|_| {
            if polled {
                return Poll::Ready(7);
            }
            polled = true;
            Poll::Pending
        });
        assert_eq!(block_on(ready), 7);
    }
}
