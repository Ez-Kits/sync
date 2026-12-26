//! The open databases of the app. The page that leads a database holds its session; opening the
//! database again ends the session before, so a window that went away cannot leave a
//! transaction or a lock behind.

use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::value::{from_sql, to_sql};
use crate::Error;

/// A statement, as the TypeScript `DBQuery`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Query {
    pub sql: String,
    pub params: Vec<Value>,
    pub method: Method,
    #[serde(default)]
    pub row_mode: RowMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Method {
    Run,
    All,
    Get,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RowMode {
    #[default]
    Array,
    Object,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueryResult {
    pub rows: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affected_rows: Option<u64>,
}

/// One opened database. The connection is gone once the session ended.
struct Session {
    path: PathBuf,
    connection: Mutex<Option<Connection>>,
}

impl Session {
    /// Waits for the statement that runs, then closes; an open transaction is rolled back.
    fn end(&self) {
        lock(&self.connection).take();
    }
}

pub(crate) struct Databases {
    dir: PathBuf,
    sessions: Mutex<Sessions>,
}

#[derive(Default)]
struct Sessions {
    last_id: u32,
    open: HashMap<u32, Arc<Session>>,
}

impl Sessions {
    /// End the sessions on `path`.
    fn end(&mut self, path: &Path) {
        self.open.retain(|_, session| {
            let other = session.path != path;
            if !other {
                session.end();
            }
            other
        });
    }
}

impl Databases {
    /// Databases kept in `dir`, which is created with the first one.
    pub fn new(dir: PathBuf) -> Databases {
        Databases {
            dir,
            sessions: Mutex::default(),
        }
    }

    /// Open `filename`, ending the session that had it open. Returns the new session's id.
    pub fn open(&self, filename: &str) -> Result<u32, Error> {
        let path = self.path(filename)?;
        let mut sessions = lock(&self.sessions);
        sessions.end(&path);
        fs::create_dir_all(&self.dir)?;
        let connection = Connection::open(&path)?;
        // WAL with FULL: a committed write survives a power loss.
        connection.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;")?;
        sessions.last_id += 1;
        let id = sessions.last_id;
        let connection = Mutex::new(Some(connection));
        sessions
            .open
            .insert(id, Arc::new(Session { path, connection }));
        Ok(id)
    }

    /// Run a statement.
    pub fn exec(&self, session: u32, query: &Query) -> Result<QueryResult, Error> {
        let session = lock(&self.sessions).open.get(&session).cloned();
        let session = session.ok_or(Error::Closed)?;
        let connection = lock(&session.connection);
        run(connection.as_ref().ok_or(Error::Closed)?, query)
    }

    /// End a session. One that ended already is left alone.
    pub fn close(&self, session: u32) {
        if let Some(session) = lock(&self.sessions).open.remove(&session) {
            session.end();
        }
    }

    /// Delete a database and its journals, ending its session. A missing one is fine.
    pub fn destroy(&self, filename: &str) -> Result<(), Error> {
        let path = self.path(filename)?;
        // Held while deleting, so no window opens the file meanwhile.
        let mut sessions = lock(&self.sessions);
        sessions.end(&path);
        for suffix in ["", "-journal", "-wal", "-shm"] {
            match fs::remove_file(self.dir.join(format!("{filename}{suffix}"))) {
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error.into()),
                _ => {}
            }
        }
        Ok(())
    }

    /// Where `filename` lives. Refuses anything that could point outside the folder, since the
    /// name comes from a page.
    fn path(&self, filename: &str) -> Result<PathBuf, Error> {
        let mut components = Path::new(filename).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(name)), None)
                if name == filename && !filename.contains(['/', '\\', ':', '\0']) =>
            {
                Ok(self.dir.join(name))
            }
            _ => Err(Error::InvalidFilename(filename.into())),
        }
    }
}

fn run(connection: &Connection, query: &Query) -> Result<QueryResult, Error> {
    // Without parameters it may be a script of several statements, such as a migration.
    if query.method == Method::Run && query.params.is_empty() {
        connection.execute_batch(&query.sql)?;
        return Ok(QueryResult {
            rows: Vec::new(),
            affected_rows: None,
        });
    }
    let mut statement = connection.prepare_cached(&query.sql)?;
    let params = query
        .params
        .iter()
        .enumerate()
        .map(|(index, param)| to_sql(param).ok_or(Error::InvalidParameter(index + 1)))
        .collect::<Result<Vec<_>, _>>()?;
    let columns: Vec<String> = match query.row_mode {
        RowMode::Array => Vec::new(),
        RowMode::Object => statement
            .column_names()
            .into_iter()
            .map(Into::into)
            .collect(),
    };
    let width = statement.column_count();
    let mut result = statement.query(rusqlite::params_from_iter(params))?;
    let mut rows = Vec::new();
    // Every row, also for `run` and `get`: a write with RETURNING is done only then.
    while let Some(row) = result.next()? {
        if query.method == Method::Run || (query.method == Method::Get && !rows.is_empty()) {
            continue;
        }
        let cells = (0..width).map(|index| row.get_ref(index).map(from_sql));
        rows.push(match query.row_mode {
            RowMode::Array => Value::Array(cells.collect::<Result<_, _>>()?),
            RowMode::Object => Value::Object(
                columns
                    .iter()
                    .zip(cells)
                    .map(|(name, cell)| Ok((name.clone(), cell?)))
                    .collect::<Result<_, rusqlite::Error>>()?,
            ),
        });
    }
    drop(result);
    let affected_rows = (query.method == Method::Run).then(|| connection.changes());
    Ok(QueryResult {
        rows,
        affected_rows,
    })
}

/// A panic while a lock was held leaves nothing half done here: SQLite keeps the state.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    const FILE: &str = "app.db";

    fn databases() -> (TempDir, Databases) {
        let dir = tempfile::tempdir().unwrap();
        // Not created yet, as an app's data folder on its first start.
        let databases = Databases::new(dir.path().join("data"));
        (dir, databases)
    }

    fn query(method: &str, sql: &str, params: Value) -> Query {
        serde_json::from_value(json!({ "sql": sql, "params": params, "method": method })).unwrap()
    }

    fn all(databases: &Databases, session: u32, sql: &str) -> Vec<Value> {
        let query = query("all", sql, json!([]));
        databases.exec(session, &query).unwrap().rows
    }

    fn script(databases: &Databases, session: u32, sql: &str) {
        databases
            .exec(session, &query("run", sql, json!([])))
            .unwrap();
    }

    #[test]
    fn statements_run_as_the_storage_contract_says() {
        let (_dir, databases) = databases();
        let db = databases.open(FILE).unwrap();
        script(
            &databases,
            db,
            "CREATE TABLE t (id, name); CREATE TABLE u (id);",
        );

        let insert = query(
            "run",
            "INSERT INTO t VALUES (?1, ?2), (3, ?2)",
            json!([1, "a"]),
        );
        let result = databases.exec(db, &insert).unwrap();
        assert_eq!((result.rows, result.affected_rows), (vec![], Some(2)));

        let select = "SELECT id, name FROM t ORDER BY id";
        assert_eq!(
            all(&databases, db, select),
            [json!([1, "a"]), json!([3, "a"])]
        );
        let get = databases
            .exec(db, &query("get", select, json!([])))
            .unwrap();
        assert_eq!((get.rows, get.affected_rows), (vec![json!([1, "a"])], None));

        let mut objects = query("all", "SELECT * FROM t WHERE id = ?", json!([3]));
        objects.row_mode = RowMode::Object;
        assert_eq!(
            databases.exec(db, &objects).unwrap().rows,
            [json!({ "id": 3, "name": "a" })]
        );

        let returning = query(
            "run",
            "DELETE FROM t WHERE name = ? RETURNING id",
            json!(["a"]),
        );
        assert_eq!(
            databases.exec(db, &returning).unwrap().affected_rows,
            Some(2)
        );
        assert!(all(&databases, db, "SELECT * FROM t").is_empty());
    }

    #[test]
    fn errors_reach_the_page_as_text() {
        let (_dir, databases) = databases();
        let db = databases.open(FILE).unwrap();
        let error = |query| {
            let error = databases.exec(db, &query).unwrap_err();
            serde_json::to_value(error).unwrap()
        };
        assert!(error(query("all", "SELECT nope", json!([])))
            .as_str()
            .unwrap()
            .contains("no such column: nope"));
        assert_eq!(
            error(query("all", "SELECT ?, ?", json!([1, [2]]))),
            "parameter 2 has a type that SQLite cannot store"
        );
        assert!(databases
            .exec(db, &query("all", "SELECT ?", json!([])))
            .is_err());
    }

    #[test]
    fn opening_again_ends_the_session_and_its_transaction() {
        let (_dir, databases) = databases();
        let first = databases.open(FILE).unwrap();
        script(&databases, first, "CREATE TABLE t (id)");
        script(&databases, first, "BEGIN; INSERT INTO t VALUES (1);");

        let second = databases.open(FILE).unwrap();
        assert!(all(&databases, second, "SELECT * FROM t").is_empty());
        let late = databases.exec(first, &query("run", "INSERT INTO t VALUES (2)", json!([])));
        assert!(matches!(late, Err(Error::Closed)));
        // The window that went away must not close its successor's session.
        databases.close(first);
        script(&databases, second, "INSERT INTO t VALUES (3)");

        let other = databases.open("other.db").unwrap();
        databases.close(second);
        assert!(all(&databases, other, "SELECT 1") == [json!([1])]);
        let reopened = databases.open(FILE).unwrap();
        assert_eq!(all(&databases, reopened, "SELECT id FROM t"), [json!([3])]);
    }

    #[test]
    fn destroy_deletes_every_file_of_the_database() {
        let (dir, databases) = databases();
        databases.destroy(FILE).unwrap();
        let db = databases.open(FILE).unwrap();
        script(&databases, db, "CREATE TABLE t (id)");
        assert!(dir.path().join("data/app.db-wal").exists());

        databases.destroy(FILE).unwrap();
        assert_eq!(fs::read_dir(dir.path().join("data")).unwrap().count(), 0);
        assert!(matches!(
            databases.exec(db, &query("all", "SELECT 1", json!([]))),
            Err(Error::Closed)
        ));

        fs::create_dir(dir.path().join("data/folder")).unwrap();
        assert!(matches!(databases.destroy("folder"), Err(Error::Io(_))));
    }

    #[test]
    fn only_plain_file_names_are_accepted() {
        let (_dir, databases) = databases();
        for name in [
            "",
            ".",
            "..",
            "../app.db",
            "a/b.db",
            "a\\b.db",
            "/etc/app.db",
            "C:app.db",
            "app.db/",
            "app\0.db",
        ] {
            for result in [databases.open(name).map(drop), databases.destroy(name)] {
                assert!(
                    matches!(result, Err(Error::InvalidFilename(_))),
                    "{name:?} was accepted"
                );
            }
        }
    }
}
