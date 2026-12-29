//! Runs the conformance suite (`crates/ezsync-conformance/scenarios`) against the native
//! client: its SQLite database, with and without tables, and the app's own; local writes,
//! resolver and sync events, with a scripted server.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use ezsync::core::engine::{
    LocalFuture, PullSink, PushError, PushRequest, Subscription, Transport,
};
use ezsync::core::host::{Dialect, Executor, HostError, HostFuture, Param, Row};
use ezsync::core::store::Store;
use ezsync::core::{Event, Map, Op, PrimaryKey, RecordKey, Value};
use ezsync::{
    Client, DatabaseAdapter, DatabaseTransaction, Resolution, SqlValue, SyncEvent, TransactionBody,
};
use ezsync_conformance::{ChangeType, RemoteChange, Resolver, Scenario, Server, Step};
use tokio::sync::broadcast::Receiver;

/// Time a step may take: enough for a stream to reconnect, not for parked writes to retry.
const STEP: Duration = Duration::from_millis(1_000);

fn value(json: &impl serde::Serialize) -> Value {
    ezsync::to_core(&serde_json::to_value(json).unwrap())
}

fn remote_event(change: &RemoteChange) -> Event {
    let op = match change.kind {
        ChangeType::Create => Op::Create(value(&change.data)),
        ChangeType::Update => Op::Update(value(&change.data)),
        ChangeType::Delete => Op::Delete(value(&change.id)),
    };
    Event::new("todos", op).with_rev(change.rev)
}

#[derive(Default)]
struct ServerState {
    server: Server,
    answered: BTreeSet<String>,
    accepted: Vec<String>,
    accepted_revs: BTreeMap<String, u64>,
    streams: Vec<PullSink>,
}

struct ScriptedTransport(Rc<RefCell<ServerState>>);

struct Closed;

impl Subscription for Closed {
    fn close(self: Box<Self>) {}
}

impl Transport for ScriptedTransport {
    fn push<'a>(&'a self, request: PushRequest<'a>) -> LocalFuture<'a, Result<(), PushError>> {
        Box::pin(async move {
            let ids: Vec<String> = request
                .events
                .iter()
                .map(|e| e.event_id.clone().unwrap())
                .collect();
            {
                let mut state = self.0.borrow_mut();
                if ids.iter().any(|id| state.server.rejects.contains(id)) {
                    return Err(PushError::Rejected("permission-denied".into()));
                }
                let conflict = ids
                    .iter()
                    .find(|id| {
                        state.server.conflicts.contains_key(*id) && !state.answered.contains(*id)
                    })
                    .cloned();
                if let Some(id) = conflict {
                    state.answered.insert(id.clone());
                    return Err(PushError::Conflict(
                        state.server.conflicts[&id]
                            .iter()
                            .map(remote_event)
                            .collect(),
                    ));
                }
                for event in request.events {
                    let id = event.event_id.clone().unwrap();
                    state.accepted.push(id.clone());
                    if let Some(rev) = event.rev {
                        state.accepted_revs.insert(id, rev);
                    }
                }
            }
            request
                .ack
                .acknowledge(request.events)
                .await
                .map_err(PushError::Failed)
        })
    }

    fn pull<'a>(
        &'a self,
        _checkpoints: Vec<(String, String)>,
        sink: PullSink,
    ) -> HostFuture<'a, Box<dyn Subscription>> {
        self.0.borrow_mut().streams.push(sink);
        Box::pin(async { Ok(Box::new(Closed) as Box<dyn Subscription>) })
    }
}

/// A second connection to the client's file, to seed and inspect the `ez_sync_*` tables.
struct Inspect(rusqlite::Connection);

impl Executor for Inspect {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        let mut statement = self.0.prepare(sql).unwrap();
        let columns = statement.column_count();
        let params: Vec<rusqlite::types::Value> = params
            .iter()
            .map(|param| match param {
                Param::Null => rusqlite::types::Value::Null,
                Param::Int(number) => (*number).into(),
                Param::Text(text) => text.clone().into(),
            })
            .collect();
        let rows: Vec<Row> = statement
            .query_map(rusqlite::params_from_iter(params), |row| {
                Ok((0..columns)
                    .map(|index| match row.get_ref_unwrap(index) {
                        rusqlite::types::ValueRef::Integer(n) => Value::Number(n as f64),
                        rusqlite::types::ValueRef::Text(text) => {
                            Value::String(String::from_utf8_lossy(text).into())
                        }
                        _ => Value::Null,
                    })
                    .collect())
            })
            .unwrap()
            .map(Result::unwrap)
            .collect();
        Box::pin(async move { Ok(rows) })
    }
}

fn record(id: &str) -> RecordKey {
    RecordKey::new("todos", id)
}

fn drain(events: &mut Receiver<SyncEvent>, parked: &mut Vec<String>) {
    while let Ok(event) = events.try_recv() {
        if let SyncEvent::PushRejected { event_id, .. } = event {
            parked.push(event_id);
        }
    }
}

#[derive(Clone, Copy, Debug)]
enum Storage {
    /// JSON documents in the client's own database.
    Documents,
    /// A table in the client's own database.
    Table,
    /// A table in the app's database.
    App,
}

const TABLE: &str = "CREATE TABLE todos (id INTEGER PRIMARY KEY, title TEXT, done BOOLEAN)";

/// An app's database library whose every step waits.
struct AppDatabase(Rc<rusqlite::Connection>);

struct AppTransaction(Rc<rusqlite::Connection>);

impl AppTransaction {
    async fn run(
        &self,
        sql: &str,
        arguments: &[SqlValue],
    ) -> Result<Vec<Vec<SqlValue>>, HostError> {
        tokio::task::yield_now().await;
        let error = |error: rusqlite::Error| HostError(error.to_string());
        let arguments = arguments.iter().map(|argument| match argument {
            SqlValue::Null => rusqlite::types::Value::Null,
            SqlValue::Integer(number) => (*number).into(),
            SqlValue::Real(number) => (*number).into(),
            SqlValue::Text(text) => text.clone().into(),
        });
        let mut statement = self.0.prepare(sql).map_err(error)?;
        let columns = statement.column_count();
        let rows = statement.query_map(rusqlite::params_from_iter(arguments), |row| {
            (0..columns)
                .map(|index| {
                    Ok(match row.get(index)? {
                        rusqlite::types::Value::Integer(number) => SqlValue::Integer(number),
                        rusqlite::types::Value::Real(number) => SqlValue::Real(number),
                        rusqlite::types::Value::Text(text) => SqlValue::Text(text),
                        _ => SqlValue::Null,
                    })
                })
                .collect()
        });
        let rows: Result<Vec<_>, _> = rows.map_err(error)?.collect();
        rows.map_err(error)
    }
}

impl DatabaseTransaction for AppTransaction {
    fn execute<'a>(&'a self, sql: &'a str, arguments: &'a [SqlValue]) -> HostFuture<'a, ()> {
        Box::pin(async move { self.run(sql, arguments).await.map(drop) })
    }

    fn query<'a>(
        &'a self,
        sql: &'a str,
        arguments: &'a [SqlValue],
    ) -> HostFuture<'a, Vec<Vec<SqlValue>>> {
        Box::pin(self.run(sql, arguments))
    }
}

impl DatabaseAdapter for AppDatabase {
    fn transaction<'a>(&'a self, mut body: TransactionBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async move {
            assert!(self.0.is_autocommit(), "one transaction at a time");
            self.0.execute_batch("BEGIN").unwrap();
            tokio::task::yield_now().await;
            let result = body(Rc::new(AppTransaction(self.0.clone()))).await;
            let end = if result.is_ok() { "COMMIT" } else { "ROLLBACK" };
            self.0.execute_batch(end).unwrap();
            result
        })
    }
}

async fn run(scenario: &Scenario, storage: Storage, path: PathBuf) {
    let _ = std::fs::remove_file(&path);
    let server = Rc::new(RefCell::new(ServerState {
        server: scenario.server.clone(),
        ..Default::default()
    }));
    let mut builder = match storage {
        Storage::Documents => Client::builder().path(&path),
        Storage::Table => Client::builder()
            .path(&path)
            .migrations([TABLE])
            .table("todos", "todos"),
        Storage::App => {
            let connection = rusqlite::Connection::open(&path).unwrap();
            connection.execute_batch(TABLE).unwrap();
            Client::builder()
                .database(AppDatabase(Rc::new(connection)))
                .table("todos", "todos")
        }
    };
    builder = builder
        .dynamic_collection("todos", PrimaryKey::Single("id".into()))
        .transport(ScriptedTransport(server.clone()))
        .revisioned(scenario.revisioned);
    if let Some(resolver) = scenario.resolver.clone() {
        builder = builder.resolver(move |_| match &resolver {
            Resolver::Local => Ok(Resolution::Local),
            Resolver::Remote => Ok(Resolution::Remote),
            Resolver::Throw => Err(ezsync::Error("resolver failed".into())),
            Resolver::Data(row) => Ok(Resolution::Merge(serde_json::Value::Object(row.clone()))),
        });
    }
    let client = builder.build().await.unwrap();
    let mut events = client.subscribe();
    let mut parked = Vec::new();
    let inspect = Inspect(rusqlite::Connection::open(&path).unwrap());
    let store = Store::new(Dialect::Sqlite);
    for (id, row) in &scenario.given.rows {
        let row = serde_json::to_string(row).unwrap();
        let sql = match storage {
            Storage::Documents => {
                "INSERT INTO ez_sync_rows (collection, id, data) VALUES ('todos', ?1, ?2)"
            }
            _ => "INSERT INTO todos (id, title, done) VALUES (?1, ?2 ->> 'title', ?2 ->> 'done')",
        };
        inspect.0.execute(sql, (id, row)).unwrap();
    }
    for (id, rev) in &scenario.given.revisions {
        store
            .upsert_revision(&inspect, &record(id), *rev)
            .await
            .unwrap();
    }
    if let Some(checkpoint) = &scenario.given.checkpoint {
        store
            .save_checkpoint(&inspect, "todos", Some(checkpoint))
            .await
            .unwrap();
    }

    let label = |what: &str| format!("{} ({storage:?}): {what}", scenario.name);
    for step in &scenario.steps {
        match step {
            Step::Start => {
                client.start();
                tokio::time::sleep(STEP).await;
            }
            Step::Sync => {
                client.push_now();
                tokio::time::sleep(STEP).await;
            }
            Step::RetryRejected => {
                client.retry_rejected();
                tokio::time::sleep(STEP).await;
            }
            Step::Write(write) => {
                let id = Value::Number(write.record_id.parse().unwrap());
                let mut data = Map::new();
                data.insert("id", id.clone());
                if let Some(fields) = write.data.as_ref().map(value) {
                    data = data.spread(fields.as_object().unwrap());
                }
                let op = match write.kind {
                    ChangeType::Delete => Op::Delete(id),
                    ChangeType::Create => Op::Create(Value::Object(data)),
                    ChangeType::Update => Op::Update(Value::Object(data)),
                };
                client
                    .write_as(write.id.clone(), "todos", op)
                    .await
                    .unwrap();
            }
            Step::Pull(pull) => {
                let sink = server
                    .borrow()
                    .streams
                    .last()
                    .cloned()
                    .expect("no pull stream");
                sink.commit(
                    pull.changes.iter().map(remote_event).collect(),
                    vec![("todos".into(), pull.checkpoint.clone())],
                    false,
                );
                tokio::time::sleep(STEP).await;
            }
            Step::Server(next) => server.borrow_mut().server = next.clone(),
            Step::Discard(id) => {
                drain(&mut events, &mut parked);
                assert!(parked.contains(id), "{}", label("no parked event"));
                client.discard(id).await.unwrap();
                tokio::time::sleep(STEP).await;
            }
            Step::Expect(want) => {
                drain(&mut events, &mut parked);
                if let Some(rows) = &want.rows {
                    let want: BTreeMap<String, serde_json::Value> = rows
                        .iter()
                        .map(|(id, row)| (id.clone(), serde_json::Value::Object(row.clone())))
                        .collect();
                    let got: BTreeMap<String, serde_json::Value> = client
                        .fetch_rows("todos")
                        .await
                        .unwrap()
                        .into_iter()
                        .map(|mut row| {
                            // A table has every column, a document only the fields it got.
                            row.as_object_mut()
                                .unwrap()
                                .retain(|_, field| !field.is_null());
                            row
                        })
                        .map(|row| (row["id"].to_string(), row))
                        .collect();
                    assert_eq!(got, want, "{}", label("rows"));
                }
                let ids = client.pending_ids().await.unwrap();
                if let Some(want) = &want.pending {
                    assert_eq!(&ids, want, "{}", label("pending"));
                }
                if let Some(count) = want.pending_count {
                    assert_eq!(ids.len(), count, "{}", label("pending count"));
                    assert_eq!(client.pending_count().await.unwrap(), count);
                }
                if let Some(accepted) = &want.accepted {
                    assert_eq!(&server.borrow().accepted, accepted, "{}", label("accepted"));
                }
                if let Some(revs) = &want.accepted_revs {
                    assert_eq!(
                        &server.borrow().accepted_revs,
                        revs,
                        "{}",
                        label("accepted revs")
                    );
                }
                if let Some(want) = &want.parked {
                    assert_eq!(&parked, want, "{}", label("parked"));
                }
                for (id, rev) in want.revisions.iter().flatten() {
                    let stored = store.revision(&inspect, &record(id)).await.unwrap();
                    assert_eq!(stored, *rev, "{}", label(&format!("rev of {id}")));
                }
                if let Some(checkpoint) = &want.checkpoint {
                    let stored = store.checkpoint(&inspect, "todos").await.unwrap();
                    assert_eq!(&stored, checkpoint, "{}", label("checkpoint"));
                }
                if let Some(streams) = want.streams {
                    assert_eq!(
                        server.borrow().streams.len(),
                        streams,
                        "{}",
                        label("streams")
                    );
                }
            }
        }
    }
    client.pause();
    tokio::time::sleep(STEP).await;
    drop(client);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn conformance() {
    let scenarios = ezsync_conformance::load_all().unwrap();
    assert!(scenarios.len() >= 20);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap();
    let dir = std::env::temp_dir().join(format!("ezsync-conformance-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    tokio::task::LocalSet::new().block_on(&runtime, async {
        for scenario in &scenarios {
            for storage in [Storage::Documents, Storage::Table, Storage::App] {
                let file = format!("{}-{storage:?}.db", scenario.name);
                run(scenario, storage, dir.join(file)).await;
            }
        }
    });
    let _ = std::fs::remove_dir_all(&dir);
}
