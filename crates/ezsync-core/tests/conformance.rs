//! Runs the conformance suite (`crates/ezsync-conformance/scenarios`) against the Rust engine,
//! on SQLite, once per adapter scope.

mod support;

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use ezsync_conformance::{
    ChangeType, RemoteChange, Resolver as ScenarioResolver, Scenario, Scope, Server, Step,
};
use ezsync_core::engine::{
    ChannelConfig, Engine, EngineConfig, LocalFuture, Observer, PullSink, PushError, PushRequest,
    Resolver, Subscription, Transport,
};
use ezsync_core::host::{Dialect, HostError, HostFuture};
use ezsync_core::pull_state::PullEvent;
use ezsync_core::store::{Scope as StoreScope, StoredEvent};
use ezsync_core::{Decision, Event, KeyConfig, Op, PrimaryKey, RecordKey, Value};
use support::{Db, DbHandle, Runtime};

/// Time a step may take: enough for a stream to reconnect, not for parked writes to retry.
const STEP_MS: f64 = 1_000.0;

fn value(json: &impl serde::Serialize) -> Value {
    Value::from_json(&serde_json::to_string(json).unwrap()).unwrap()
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

#[derive(Default)]
struct Reports {
    parked: RefCell<Vec<String>>,
}

impl Observer for Reports {
    fn sync_error(&self, _error: &HostError) {}
    fn sync_success(&self) {}
    fn push_rejected(&self, event: &Event, _error: &HostError) {
        self.parked
            .borrow_mut()
            .push(event.event_id.clone().unwrap());
    }
    fn outbox_changed(&self) {}
    fn pull_state(&self, _collection: &str, _event: &PullEvent) {}
    fn remote_committed(&self, _events: &[Event]) {}
}

struct ScriptedResolver(ScenarioResolver);

impl Resolver for ScriptedResolver {
    fn resolve<'a>(
        &'a self,
        _remote: &'a Event,
        _local: Option<&'a Value>,
    ) -> HostFuture<'a, Decision> {
        Box::pin(async move {
            match &self.0 {
                ScenarioResolver::Local => Ok(Decision::Local),
                ScenarioResolver::Remote => Ok(Decision::Remote),
                ScenarioResolver::Throw => Err("resolver failed".into()),
                ScenarioResolver::Data(row) => Ok(Decision::Merge(value(row))),
            }
        })
    }
}

fn record(id: &str) -> RecordKey {
    RecordKey::new("todos", id)
}

fn run(scenario: &Scenario, scope: Scope) {
    let runtime = Runtime::new();
    let db = Db::new();
    let server = Rc::new(RefCell::new(ServerState {
        server: scenario.server.clone(),
        ..Default::default()
    }));
    let reports = Rc::new(Reports::default());
    let engine = Engine::new(EngineConfig {
        host: runtime.clone(),
        db: Rc::new(DbHandle(db.clone())),
        dialect: Dialect::Sqlite,
        observer: reports.clone(),
        resolver: scenario
            .resolver
            .clone()
            .map(|r| Rc::new(ScriptedResolver(r)) as Rc<dyn Resolver>),
        keys: vec![KeyConfig::new("todos", PrimaryKey::Single("id".into()))],
        channels: vec![ChannelConfig {
            name: if scope == Scope::Global {
                "global".into()
            } else {
                "todos".into()
            },
            collections: vec!["todos".into()],
            revisioned: if scenario.revisioned {
                vec!["todos".into()]
            } else {
                vec![]
            },
            transport: Rc::new(ScriptedTransport(server.clone())),
        }],
    });
    let store = engine.store();
    let block =
        |future: LocalFuture<'static, Result<(), HostError>>| runtime.block_on(future).unwrap();
    {
        let engine = engine.clone();
        block(Box::pin(async move { engine.initialize().await }));
    }
    let db2 = db.clone();
    let given = scenario.given.clone();
    for (id, row) in &given.rows {
        db.rows.borrow_mut().insert(id.clone(), value(row));
    }
    let setup = store.clone();
    block(Box::pin(async move {
        let store = setup;
        for (id, rev) in &given.revisions {
            store.upsert_revision(&*db2, &record(id), *rev).await?;
        }
        if let Some(checkpoint) = &given.checkpoint {
            store
                .save_checkpoint(&*db2, "todos", Some(checkpoint))
                .await?;
        }
        Ok(())
    }));

    let label = |what: &str| format!("{scope:?}: {}: {what}", scenario.name);
    for step in &scenario.steps {
        match step {
            Step::Start => {
                engine.start(0);
                runtime.idle(STEP_MS);
            }
            Step::Sync => {
                engine.notify_outbox_changed(&["todos"]);
                runtime.idle(STEP_MS);
            }
            Step::RetryRejected => {
                engine.retry_rejected();
                runtime.idle(STEP_MS);
            }
            Step::Write(write) => {
                let id = Value::Number(write.record_id.parse().unwrap());
                let mut data = ezsync_core::Map::new();
                data.insert("id", id.clone());
                if let Some(fields) = write.data.as_ref().map(value) {
                    data = data.spread(fields.as_object().unwrap());
                }
                let mut rows = db.rows.borrow_mut();
                let op = match write.kind {
                    ChangeType::Delete => {
                        rows.remove(&write.record_id);
                        Op::Delete(id)
                    }
                    ChangeType::Create => {
                        rows.insert(write.record_id.clone(), Value::Object(data.clone()));
                        Op::Create(Value::Object(data))
                    }
                    ChangeType::Update => {
                        let current = rows
                            .get(&write.record_id)
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        rows.insert(
                            write.record_id.clone(),
                            Value::Object(current.spread(&data)),
                        );
                        Op::Update(Value::Object(data))
                    }
                };
                drop(rows);
                let event = StoredEvent {
                    id: write.id.clone(),
                    collection: "todos".into(),
                    record_id: write.record_id.clone(),
                    op,
                    created_at: 1,
                };
                let db2 = db.clone();
                let store = store.clone();
                block(Box::pin(async move {
                    store.append_events(&*db2, &[event]).await
                }));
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
                runtime.idle(STEP_MS);
            }
            Step::Server(next) => server.borrow_mut().server = next.clone(),
            Step::Discard(id) => {
                assert!(
                    reports.parked.borrow().contains(id),
                    "{}",
                    label("no parked event")
                );
                let engine = engine.clone();
                let id = id.clone();
                block(Box::pin(async move { engine.discard(&id).await }));
                runtime.idle(STEP_MS);
            }
            Step::Expect(want) => {
                if let Some(rows) = &want.rows {
                    let want: BTreeMap<String, Value> = rows
                        .iter()
                        .map(|(id, row)| (id.clone(), value(row)))
                        .collect();
                    assert_eq!(*db.rows.borrow(), want, "{}", label("rows"));
                }
                let pending = {
                    let db2 = db.clone();
                    let store = store.clone();
                    runtime.block_on(async move {
                        store.pending_events(&*db2, StoreScope::All).await.unwrap()
                    })
                };
                let ids: Vec<String> = pending.iter().map(|event| event.id.clone()).collect();
                if let Some(want) = &want.pending {
                    assert_eq!(&ids, want, "{}", label("pending"));
                }
                if let Some(count) = want.pending_count {
                    assert_eq!(ids.len(), count, "{}", label("pending count"));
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
                if let Some(parked) = &want.parked {
                    assert_eq!(&*reports.parked.borrow(), parked, "{}", label("parked"));
                }
                for (id, rev) in want.revisions.iter().flatten() {
                    let db2 = db.clone();
                    let key = record(id);
                    let stored = runtime.block_on({
                        let store = store.clone();
                        async move { store.revision(&*db2, &key).await.unwrap() }
                    });
                    assert_eq!(stored, *rev, "{}", label(&format!("rev of {id}")));
                }
                if let Some(checkpoint) = &want.checkpoint {
                    let db2 = db.clone();
                    let stored = runtime.block_on({
                        let store = store.clone();
                        async move { store.checkpoint(&*db2, "todos").await.unwrap() }
                    });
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
    engine.stop(0);
    runtime.idle(STEP_MS);
}

#[test]
fn conformance() {
    let scenarios = ezsync_conformance::load_all().unwrap();
    assert!(scenarios.len() >= 20);
    for scenario in &scenarios {
        for scope in &scenario.scopes {
            run(scenario, *scope);
        }
    }
}
