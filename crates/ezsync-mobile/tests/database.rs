//! Tables, queries, and the app's own database through a foreign adapter.

use std::sync::{Arc, Mutex};

use ezsync_mobile::{
    open_engine, CollectionConfig, DatabaseAdapter, DatabaseSteps, Engine, EngineConfig,
    EngineEvent, EventListener, SqlValue, SyncError, TableConfig, Write,
};
use rusqlite::types::Value;
use rusqlite::Connection;

struct Silent;

impl EventListener for Silent {
    fn on_event(&self, _event: EngineEvent) {}
}

const TODOS: &str = "CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, done INTEGER NOT NULL, tags TEXT, weight REAL)";

fn config(migrations: &[&str]) -> EngineConfig {
    EngineConfig {
        path: None,
        collections: vec![CollectionConfig {
            name: "todos".into(),
            key: vec!["id".into()],
            table: Some(TableConfig {
                name: "todos".into(),
                booleans: vec!["done".into()],
                json: vec!["tags".into()],
            }),
        }],
        migrations: migrations.iter().map(ToString::to_string).collect(),
    }
}

async fn open(adapter: Arc<dyn DatabaseAdapter>) -> Result<Arc<Engine>, SyncError> {
    open_engine(config(&[]), Arc::new(Silent), None, vec![], Some(adapter)).await
}

fn insert(row: &str) -> Write {
    Write::Insert {
        collection: "todos".into(),
        row: row.into(),
    }
}

#[tokio::test]
async fn queries() {
    let engine = open_engine(config(&[TODOS]), Arc::new(Silent), None, vec![], None)
        .await
        .unwrap();
    engine
        .write(vec![
            insert(ROW),
            insert(r#"{"id":"2","title":"b","done":true}"#),
        ])
        .await
        .unwrap();
    let sql = "SELECT id, title FROM todos WHERE done = ?";
    let open = engine.query(sql.into(), "[false]".into()).await.unwrap();
    assert_eq!(open, r#"[{"id":"1","title":"a"}]"#);
    let sql = "SELECT a.id, b.id FROM todos a, todos b WHERE a.id < b.id";
    let pairs = engine.query_rows(sql.into(), "[]".into()).await.unwrap();
    assert_eq!(pairs.columns, ["id", "id"]);
    assert_eq!(pairs.rows, r#"[["1","2"]]"#);
    assert!(engine.query("SELECT".into(), "[]".into()).await.is_err());
    assert!(engine.query(sql.into(), "nope".into()).await.is_err());
}

/// A library whose transactions are closures on a thread of their own, or suspend.
struct Library {
    connection: Arc<Mutex<Connection>>,
    suspends: bool,
    /// Leave after this many statements, with success.
    leaves_after: usize,
}

impl Library {
    fn new(suspends: bool, leaves_after: usize) -> Arc<Library> {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(TODOS).unwrap();
        Arc::new(Library {
            connection: Arc::new(Mutex::new(connection)),
            suspends,
            leaves_after,
        })
    }

    fn count(&self, sql: &str) -> i64 {
        let connection = self.connection.lock().unwrap();
        connection.query_row(sql, (), |row| row.get(0)).unwrap()
    }
}

fn run(
    connection: &Connection,
    sql: &str,
    arguments: Vec<SqlValue>,
) -> rusqlite::Result<Vec<Vec<SqlValue>>> {
    let arguments = arguments.into_iter().map(|argument| match argument {
        SqlValue::Null => Value::Null,
        SqlValue::Integer { value } => value.into(),
        SqlValue::Real { value } => value.into(),
        SqlValue::Text { value } => value.into(),
    });
    let mut statement = connection.prepare(sql)?;
    let columns = statement.column_count();
    let rows = statement.query_map(rusqlite::params_from_iter(arguments), |row| {
        (0..columns)
            .map(|index| {
                Ok(match row.get(index)? {
                    Value::Integer(value) => SqlValue::Integer { value },
                    Value::Real(value) => SqlValue::Real { value },
                    Value::Text(value) => SqlValue::Text { value },
                    _ => SqlValue::Null,
                })
            })
            .collect()
    })?;
    rows.collect()
}

fn answer(connection: &Connection, steps: &DatabaseSteps, step: ezsync_mobile::SqlStep) {
    match run(connection, &step.sql, step.arguments) {
        Ok(rows) if step.returns_rows => steps.answer(rows),
        Ok(rows) => {
            assert!(rows.is_empty());
            steps.answer(vec![]);
        }
        Err(error) => steps.fail(error.to_string()),
    }
}

fn exec(connection: &Mutex<Connection>, sql: &str) {
    connection.lock().unwrap().execute_batch(sql).unwrap();
}

#[async_trait::async_trait]
impl DatabaseAdapter for Library {
    async fn transaction(&self, steps: Arc<DatabaseSteps>) -> Result<(), SyncError> {
        let connection = self.connection.clone();
        let leaves_after = self.leaves_after;
        exec(&connection, "BEGIN");
        let result = if self.suspends {
            let mut done = 0;
            loop {
                if done == leaves_after {
                    break Ok(());
                }
                match steps.next().await {
                    Ok(Some(step)) => answer(&connection.lock().unwrap(), &steps, step),
                    Ok(None) => break Ok(()),
                    Err(error) => break Err(error),
                }
                done += 1;
            }
        } else {
            let connection = connection.clone();
            let work = move || -> Result<(), SyncError> {
                let connection = connection.lock().unwrap();
                while let Some(step) = steps.wait_next()? {
                    answer(&connection, &steps, step);
                }
                Ok(())
            };
            let (done, result) = tokio::sync::oneshot::channel();
            std::thread::spawn(move || done.send(work()));
            result.await.unwrap()
        };
        exec(
            &connection,
            if result.is_ok() { "COMMIT" } else { "ROLLBACK" },
        );
        result
    }
}

const ROW: &str = r#"{"id":"1","title":"a","done":false,"tags":["x"],"weight":1.5}"#;

#[tokio::test]
async fn the_apps_database() {
    for suspends in [true, false] {
        let library = Library::new(suspends, usize::MAX);
        let engine = open(library.clone()).await.unwrap();
        engine.write(vec![insert(ROW)]).await.unwrap();
        let stored = engine.get("todos".into(), r#""1""#.into()).await.unwrap();
        let expected: serde_json::Value = serde_json::from_str(ROW).unwrap();
        let stored: serde_json::Value = serde_json::from_str(&stored.unwrap()).unwrap();
        assert_eq!(stored, expected);
        assert_eq!(
            library.count("SELECT count(*) FROM todos WHERE tags = '[\"x\"]' AND done = 0"),
            1
        );
        assert_eq!(library.count("SELECT count(*) FROM ez_sync_events"), 1);
        assert_eq!(engine.pending_count().await.unwrap(), 1);

        // All or nothing, with the database's own words.
        let bad = vec![
            insert(r#"{"id":"2","title":"b","done":true}"#),
            insert(r#"{"id":"3"}"#),
        ];
        let error = engine.write(bad).await.unwrap_err();
        assert!(error.to_string().contains("NOT NULL"), "{error}");
        assert_eq!(library.count("SELECT count(*) FROM todos"), 1);

        let error = engine
            .query("SELECT 1".into(), "[]".into())
            .await
            .unwrap_err();
        assert!(error.to_string().contains("app's database"), "{error}");
        engine.shutdown().await;
    }
}

#[tokio::test]
async fn an_adapter_that_ends_early() {
    let error = open(Library::new(true, 1)).await.unwrap_err();
    assert!(
        error.to_string().contains("ended the transaction"),
        "{error}"
    );
}
