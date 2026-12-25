//! Engine behaviour the conformance suite does not reach: pull signals, chunked batches,
//! stream failures and reconnects, push retries, sessions, leadership loss, and a fault sweep
//! that fails every host call of a workflow in turn.

mod support;

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;

use ezsync_core::engine::{
    ChannelConfig, Engine, EngineConfig, LocalFuture, Observer, PullSink, PushError, PushRequest,
    Resolver, Subscription, Transport, CLIENT_ID_KEY,
};
use ezsync_core::host::{Dialect, HostError, HostFuture};
use ezsync_core::pull_state::PullEvent;
use ezsync_core::store::{Scope, StoredEvent};
use ezsync_core::{Decision, Event, KeyConfig, Map, Op, PrimaryKey, RecordKey, Value};
use support::{Db, DbHandle, Runtime};

const STEP_MS: f64 = 1_000.0;

/// How the server answers the next push.
#[derive(Clone)]
enum Answer {
    Accept,
    /// Accept, but acknowledge the events without their `rev`.
    AcceptWithoutRev,
    /// Acknowledge the first `n` events, then refuse the rest.
    AcceptThenReject(usize),
    Reject,
    Fail,
    Conflict(Vec<Event>),
    /// Accept after other tasks ran.
    AcceptLater,
    /// Fail after other tasks ran.
    FailLater,
    /// Accept, ignoring a failed acknowledgement.
    AcceptIgnoringAck,
}

#[derive(Default)]
struct Script {
    answers: VecDeque<Answer>,
    pushes: Vec<Vec<String>>,
    streams: Vec<PullSink>,
    checkpoints: Vec<Vec<(String, String)>>,
    pull_failures: u32,
    /// Fail the stream from inside `pull`, before it resolves.
    fail_inside_pull: bool,
    /// `pull` resolves after other tasks ran.
    slow_pull: bool,
}

struct Scripted(Rc<RefCell<Script>>, Rc<Cell<u32>>);

struct Sub(Rc<Cell<u32>>);

impl Subscription for Sub {
    fn close(self: Box<Self>) {
        self.0.set(self.0.get() + 1);
    }
}

impl Transport for Scripted {
    fn push<'a>(&'a self, request: PushRequest<'a>) -> LocalFuture<'a, Result<(), PushError>> {
        Box::pin(async move {
            let answer = {
                let mut script = self.0.borrow_mut();
                script.pushes.push(
                    request
                        .events
                        .iter()
                        .map(|e| e.event_id.clone().unwrap())
                        .collect(),
                );
                script.answers.pop_front().unwrap_or(Answer::Accept)
            };
            match answer {
                Answer::Accept => request
                    .ack
                    .acknowledge(request.events)
                    .await
                    .map_err(PushError::Failed),
                Answer::AcceptWithoutRev => {
                    let events: Vec<Event> = request
                        .events
                        .iter()
                        .cloned()
                        .map(|e| e.with_rev(None))
                        .collect();
                    request
                        .ack
                        .acknowledge(&events)
                        .await
                        .map_err(PushError::Failed)
                }
                Answer::AcceptThenReject(n) => {
                    request.ack.acknowledge(&request.events[..n]).await?;
                    Err(PushError::Rejected("refused".into()))
                }
                Answer::Reject => Err(PushError::Rejected("refused".into())),
                Answer::Fail => Err(PushError::Failed("offline".into())),
                Answer::Conflict(events) => Err(PushError::Conflict(events)),
                Answer::AcceptLater => {
                    support::YieldNow::default().await;
                    request
                        .ack
                        .acknowledge(request.events)
                        .await
                        .map_err(PushError::Failed)
                }
                Answer::FailLater => {
                    support::YieldNow::default().await;
                    Err(HostError::from("offline").into())
                }
                Answer::AcceptIgnoringAck => {
                    let _ = request.ack.acknowledge(request.events).await;
                    Ok(())
                }
            }
        })
    }

    fn pull<'a>(
        &'a self,
        checkpoints: Vec<(String, String)>,
        sink: PullSink,
    ) -> HostFuture<'a, Box<dyn Subscription>> {
        Box::pin(async move {
            let (fail, fail_inside, slow) = {
                let mut script = self.0.borrow_mut();
                script.checkpoints.push(checkpoints);
                script.streams.push(sink.clone());
                let fail = script.pull_failures > 0;
                if fail {
                    script.pull_failures -= 1;
                }
                (fail, script.fail_inside_pull, script.slow_pull)
            };
            if slow {
                support::YieldNow::default().await;
            }
            if fail_inside {
                sink.error("dropped while connecting".into());
            }
            if fail {
                return Err("cannot connect".into());
            }
            Ok(Box::new(Sub(self.1.clone())) as Box<dyn Subscription>)
        })
    }
}

#[derive(Default)]
struct Log {
    entries: RefCell<Vec<String>>,
    can_commit: Cell<bool>,
    /// Lose leadership at the next remote commit.
    revoke_on_commit: Cell<bool>,
}

impl Log {
    fn push(&self, entry: String) {
        self.entries.borrow_mut().push(entry);
    }

    fn has(&self, entry: &str) -> bool {
        self.entries.borrow().iter().any(|e| e == entry)
    }

    fn count(&self, prefix: &str) -> usize {
        self.entries
            .borrow()
            .iter()
            .filter(|e| e.starts_with(prefix))
            .count()
    }
}

impl Observer for Log {
    fn sync_error(&self, error: &HostError) {
        self.push(format!("error: {error}"));
    }
    fn sync_success(&self) {
        self.push("success".into());
    }
    fn push_rejected(&self, event: &Event, error: &HostError) {
        self.push(format!(
            "rejected {} ({error})",
            event.event_id.as_deref().unwrap()
        ));
    }
    fn outbox_changed(&self) {
        self.push("outbox".into());
    }
    fn pull_state(&self, collection: &str, event: &PullEvent) {
        let event = match event {
            PullEvent::Started => "started".into(),
            PullEvent::Stopped => "stopped".into(),
            PullEvent::Committed { count, .. } => format!("committed {count}"),
            PullEvent::Previewed { has_data } => format!("previewed {has_data}"),
            PullEvent::Count { total } => format!("count {total}"),
            PullEvent::CaughtUp { .. } => "caught up".into(),
        };
        self.push(format!("{collection}: {event}"));
    }
    fn remote_committed(&self, events: &[Event]) {
        self.push(format!("remote {}", events.len()));
        if self.revoke_on_commit.get() {
            self.can_commit.set(false);
        }
    }
    fn can_commit(&self) -> bool {
        self.can_commit.get()
    }
}

/// A resolver that answers with a fixed decision.
struct Fixed(Decision);

impl Resolver for Fixed {
    fn resolve<'a>(
        &'a self,
        _remote: &'a Event,
        _local: Option<&'a Value>,
    ) -> HostFuture<'a, Decision> {
        Box::pin(async move { Ok(self.0.clone()) })
    }
}

#[derive(Default)]
struct Options {
    resolver: Option<Decision>,
    keys: Vec<KeyConfig>,
    revisioned: bool,
    /// Extra channels, for `lists`.
    second_channel: bool,
}

struct Harness {
    runtime: Rc<Runtime>,
    db: Rc<Db>,
    engine: Engine,
    script: Rc<RefCell<Script>>,
    closed: Rc<Cell<u32>>,
    log: Rc<Log>,
}

fn row(entries: &[(&str, Value)]) -> Value {
    Value::Object(entries.iter().cloned().collect::<Map>())
}

fn todo(id: f64, title: &str) -> Value {
    row(&[("id", id.into()), ("title", title.into())])
}

impl Harness {
    fn new(options: Options) -> Harness {
        Harness::on(Runtime::new(), Db::new(), options)
    }

    fn on(runtime: Rc<Runtime>, db: Rc<Db>, options: Options) -> Harness {
        let script = Rc::new(RefCell::new(Script::default()));
        let closed = Rc::new(Cell::new(0));
        let log = Rc::new(Log::default());
        log.can_commit.set(true);
        let transport = Rc::new(Scripted(script.clone(), closed.clone()));
        let mut channels = vec![ChannelConfig {
            name: "global".into(),
            collections: vec!["todos".into(), "members".into()],
            revisioned: if options.revisioned {
                vec!["todos".into()]
            } else {
                vec![]
            },
            transport: transport.clone(),
        }];
        if options.second_channel {
            channels.push(ChannelConfig {
                name: "lists".into(),
                collections: vec!["lists".into()],
                revisioned: vec![],
                transport,
            });
        }
        let mut keys = options.keys;
        keys.push(KeyConfig::new("todos", PrimaryKey::Single("id".into())));
        let engine = Engine::new(EngineConfig {
            host: runtime.clone(),
            db: Rc::new(DbHandle(db.clone())),
            dialect: Dialect::Sqlite,
            observer: log.clone(),
            resolver: options
                .resolver
                .map(|decision| Rc::new(Fixed(decision)) as Rc<dyn Resolver>),
            keys,
            channels,
        });
        let harness = Harness {
            runtime,
            db,
            engine,
            script,
            closed,
            log,
        };
        let engine = harness.engine.clone();
        let _ = harness
            .runtime
            .block_on(async move { engine.initialize().await });
        harness
    }

    fn idle(&self) {
        self.runtime.idle(STEP_MS);
    }

    fn write(&self, id: &str, record: &str, op: Op) -> Result<(), HostError> {
        self.write_in("todos", id, record, op)
    }

    fn write_in(&self, collection: &str, id: &str, record: &str, op: Op) -> Result<(), HostError> {
        let store = self.engine.store();
        let db = self.db.clone();
        let event = StoredEvent {
            id: id.into(),
            collection: collection.into(),
            record_id: record.into(),
            op,
            created_at: 1,
        };
        self.runtime
            .block_on(async move { store.append_events(&*db, &[event]).await })
    }

    fn pending(&self) -> Vec<String> {
        let store = self.engine.store();
        let db = self.db.clone();
        let events = self
            .runtime
            .block_on(async move { store.pending_events(&*db, Scope::All).await });
        events
            .map(|events| events.into_iter().map(|e| e.id).collect())
            .unwrap_or_default()
    }

    fn revision(&self, id: &str) -> Option<u64> {
        let store = self.engine.store();
        let db = self.db.clone();
        let key = RecordKey::new("todos", id);
        self.runtime
            .block_on(async move { store.revision(&*db, &key).await })
            .unwrap()
    }

    fn sink(&self) -> PullSink {
        self.script
            .borrow()
            .streams
            .last()
            .cloned()
            .expect("no stream")
    }

    fn answer(&self, answers: impl IntoIterator<Item = Answer>) {
        self.script.borrow_mut().answers.extend(answers);
    }

    fn pushes(&self) -> Vec<Vec<String>> {
        self.script.borrow().pushes.clone()
    }

    fn discard(&self, id: &str) -> Result<(), HostError> {
        let engine = self.engine.clone();
        let id = id.to_string();
        self.runtime
            .block_on(async move { engine.discard(&id).await })
    }
}

fn update(data: Value) -> Event {
    Event::new("todos", Op::Update(data))
}

#[test]
fn signals_report_pull_state_in_order() {
    let h = Harness::new(Options::default());
    h.engine.start(0);
    h.idle();
    let sink = h.sink();
    assert!(sink.is_active());
    sink.previewed("todos", true);
    sink.commit(vec![update(todo(1.0, "a"))], vec![], true);
    sink.count("todos", 3);
    sink.commit(
        vec![update(todo(2.0, "b"))],
        vec![("todos".into(), "c1".into())],
        false,
    );
    sink.caught_up(None);
    sink.caught_up(Some(vec!["members".into()]));
    h.idle();
    let entries = h.log.entries.borrow().clone();
    let pull: Vec<&String> = entries
        .iter()
        .filter(|e| e.starts_with("todos:") || e.starts_with("members:"))
        .collect();
    assert_eq!(
        pull,
        [
            "todos: started",
            "members: started",
            "todos: previewed true",
            "todos: committed 0",
            "todos: count 3",
            "todos: committed 1",
            "todos: caught up",
            "members: caught up",
            "members: caught up",
        ]
    );
    // Signals and batches of a stopped stream are dropped.
    h.engine.stop(0);
    assert!(!sink.is_active());
    sink.caught_up(None);
    sink.commit(vec![update(todo(3.0, "c"))], vec![], false);
    h.idle();
    assert_eq!(h.db.rows.borrow().len(), 2);
    assert_eq!(h.closed.get(), 1);
}

#[test]
fn large_batches_commit_in_chunks() {
    let h = Harness::new(Options::default());
    h.engine.start(0);
    h.idle();
    let changes: Vec<Event> = (0..450).map(|i| update(todo(f64::from(i), "x"))).collect();
    h.sink()
        .commit(changes.clone(), vec![("todos".into(), "c1".into())], false);
    h.idle();
    assert_eq!(h.db.rows.borrow().len(), 450);
    assert_eq!(h.log.count("todos: committed 200"), 2);
    assert!(h.log.has("todos: committed 50"));

    // A stream that loses leadership between chunks stops there, before the checkpoint.
    h.log.revoke_on_commit.set(true);
    let more: Vec<Event> = (450..900)
        .map(|i| update(todo(f64::from(i), "x")))
        .collect();
    h.sink()
        .commit(more, vec![("todos".into(), "c2".into())], false);
    h.idle();
    assert_eq!(h.db.rows.borrow().len(), 650);
}

#[test]
fn a_chunked_batch_stops_when_its_stream_does() {
    let h = Harness::new(Options::default());
    h.engine.start(0);
    h.idle();
    let changes: Vec<Event> = (0..450).map(|i| update(todo(f64::from(i), "x"))).collect();
    h.sink().commit(changes, vec![], false);
    // Commit the first chunk, then stop while the batch waits for the next.
    (0..20)
        .find(|_| {
            h.runtime.step();
            !h.db.rows.borrow().is_empty()
        })
        .expect("the first chunk commits");
    h.engine.stop(0);
    h.idle();
    assert_eq!(h.db.rows.borrow().len(), 200);
}

#[test]
fn streams_reconnect_after_failures() {
    let h = Harness::new(Options::default());
    h.script.borrow_mut().pull_failures = 1;
    h.engine.start(0);
    h.idle();
    assert_eq!(h.script.borrow().streams.len(), 2);
    assert!(h.log.has("error: cannot connect"));

    let first = h.sink();
    first.error("dropped".into());
    assert!(h.log.has("todos: stopped"));
    // An error of a replaced stream is only reported.
    first.error("late".into());
    h.idle();
    assert_eq!(h.script.borrow().streams.len(), 3);
    assert!(h.log.has("error: late"));
    assert_eq!(h.closed.get(), 1);

    // A failing batch fails its stream.
    h.db.fail_transactions.set(1);
    h.sink().commit(vec![update(todo(1.0, "a"))], vec![], false);
    h.idle();
    assert_eq!(h.script.borrow().streams.len(), 4);
    assert!(h.log.has("error: transaction failed"));

    // Errors after stopping are dropped.
    h.engine.stop(0);
    let errors = h.log.count("error");
    h.sink().error("after stop".into());
    assert_eq!(h.log.count("error"), errors);
}

#[test]
fn a_stream_that_fails_while_connecting_reconnects() {
    let h = Harness::new(Options::default());
    h.script.borrow_mut().fail_inside_pull = true;
    h.engine.start(0);
    h.runtime.idle(100.0);
    assert_eq!(h.script.borrow().streams.len(), 1);
    assert_eq!(h.closed.get(), 1);
    h.script.borrow_mut().fail_inside_pull = false;
    h.idle();
    assert_eq!(h.script.borrow().streams.len(), 2);
}

#[test]
fn stopping_while_connecting_drops_the_stream() {
    // Stopped while the transport opens the stream: it is closed at once.
    let h = Harness::new(Options::default());
    h.script.borrow_mut().slow_pull = true;
    h.engine.start(0);
    for _ in 0..10 {
        h.runtime.step();
    }
    assert_eq!(h.script.borrow().streams.len(), 1);
    h.engine.stop(0);
    h.idle();
    assert_eq!(h.closed.get(), 1);

    // Stopped while checkpoints are read: no stream is opened.
    let h = Harness::new(Options::default());
    h.db.yielding.set(true);
    h.engine.start(0);
    h.runtime.step();
    h.runtime.step();
    h.engine.stop(0);
    h.idle();
    assert_eq!(h.script.borrow().streams.len(), 0);

    // Stopped before the connect task ran.
    let h = Harness::new(Options::default());
    h.engine.start(0);
    h.engine.stop(0);
    h.idle();
    assert_eq!(h.script.borrow().streams.len(), 0);
}

#[test]
fn restarting_ignores_the_previous_sessions_timers() {
    let h = Harness::new(Options::default());
    h.engine.start(0);
    h.idle();
    h.sink().error("dropped".into());
    // Restart before the reconnect fires: the new session connects on its own.
    h.engine.stop(0);
    h.engine.start(0);
    h.idle();
    assert_eq!(h.script.borrow().streams.len(), 2);
    h.runtime.idle(10_000.0);
    assert_eq!(h.script.borrow().streams.len(), 2);

    // The same for a parked write's retry timer.
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.answer([Answer::Reject, Answer::Reject]);
    h.engine.notify_outbox_changed(&["todos"]);
    h.idle();
    h.engine.stop(0);
    h.engine.start(0);
    h.idle();
    let pushes = h.pushes().len();
    h.runtime.idle(10_000.0);
    // Only the new session's retry ran.
    assert_eq!(h.pushes().len(), pushes + 1);
}

#[test]
fn pushes_back_off_and_stop_with_sync() {
    let h = Harness::new(Options::default());
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.answer([Answer::Fail, Answer::Fail]);
    h.engine.start(0);
    h.runtime.idle(10_000.0);
    assert_eq!(h.pushes().len(), 3);
    assert_eq!(h.log.count("error: offline"), 2);
    assert!(h.pending().is_empty());

    // Stopped during the backoff: the retry does not run.
    h.write("e2", "2", Op::Create(todo(2.0, "b"))).unwrap();
    h.answer([Answer::Fail]);
    h.engine.notify_outbox_changed(&["todos"]);
    h.runtime.idle(0.0);
    h.engine.stop(0);
    h.runtime.idle(10_000.0);
    assert_eq!(h.pushes().len(), 4);

    // Stopped during a push that then fails: not reported.
    h.engine.start(0);
    h.runtime.idle(0.0);
    h.engine.stop(0);
    h.write("e3", "3", Op::Create(todo(3.0, "c"))).unwrap();
    h.answer([Answer::FailLater]);
    let pushes = h.pushes().len();
    h.engine.start(0);
    for _ in 0..50 {
        if h.pushes().len() > pushes {
            break;
        }
        h.runtime.step();
    }
    assert_eq!(h.pushes().len(), pushes + 1);
    h.engine.stop(0);
    let errors = h.log.count("error");
    h.runtime.idle(10_000.0);
    assert_eq!(h.log.count("error"), errors);

    // Restarted during the backoff: pushes again at once.
    h.answer([Answer::Fail]);
    h.engine.start(0);
    h.runtime.idle(0.0);
    h.engine.stop(0);
    h.engine.start(0);
    h.runtime.idle(10_000.0);
    assert!(h.pending().is_empty());
}

#[test]
fn pushes_requested_during_a_push_run_after_it() {
    let h = Harness::new(Options::default());
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.answer([Answer::AcceptLater]);
    h.engine.start(0);
    h.runtime.step();
    h.runtime.step();
    h.write("e2", "2", Op::Create(todo(2.0, "b"))).unwrap();
    h.engine.notify_outbox_changed(&["todos"]);
    h.engine.notify_outbox_changed(&["elsewhere"]);
    h.idle();
    assert_eq!(h.pushes(), [vec!["e1".to_string()], vec!["e2".into()]]);
}

#[test]
fn channels_push_their_own_collections() {
    let h = Harness::new(Options {
        second_channel: true,
        ..Options::default()
    });
    assert_eq!(h.engine.channel_of("lists"), Some(1));
    assert_eq!(h.engine.channel_of("todos"), Some(0));
    assert_eq!(h.engine.channel_of("nope"), None);
    h.write_in("lists", "l1", "1", Op::Create(todo(1.0, "list")))
        .unwrap();
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.engine.start(0);
    h.idle();
    assert_eq!(h.pushes(), [vec!["e1".to_string()]]);
    // Not started: nothing to retry or push.
    h.engine.retry_rejected();
    h.engine.notify_outbox_changed(&["lists"]);
    h.idle();
    assert_eq!(h.pushes().len(), 1);
    h.engine.start(1);
    h.engine.start(1);
    h.idle();
    assert_eq!(h.pushes().len(), 2);
    h.engine.stop(1);
    h.engine.stop(1);
}

#[test]
fn refused_batches_are_narrowed_down() {
    let h = Harness::new(Options::default());
    for (id, record) in [("e1", "1"), ("e2", "2"), ("e3", "3"), ("e4", "4")] {
        h.write(id, record, Op::Create(todo(record.parse().unwrap(), "x")))
            .unwrap();
    }
    // The server takes e1, refuses e2; the halves of the rest go through.
    h.answer([
        Answer::AcceptThenReject(1),
        Answer::Reject,
        Answer::Reject,
        Answer::Accept,
        Answer::Accept,
    ]);
    h.engine.start(0);
    h.idle();
    assert_eq!(h.pending(), ["e2"]);
    assert_eq!(h.engine.parked_ids(), ["e2"]);
    assert!(h.log.has("rejected e2 (refused)"));
    // Retried and refused again: not reported again.
    h.answer([Answer::Reject]);
    h.engine.retry_rejected();
    h.idle();
    assert_eq!(h.log.count("rejected e2"), 1);
    // A retry timer is pending: another refusal does not add one.
    h.engine.retry_rejected();
    h.idle();
    // The retry timer fires and the write goes through.
    h.runtime.idle(10_000.0);
    assert!(h.pending().is_empty());
    assert!(h.engine.parked_ids().is_empty());
}

#[test]
fn a_conflict_while_narrowing_down_waits_for_its_push() {
    let h = Harness::new(Options {
        revisioned: true,
        ..Options::default()
    });
    for (id, record) in [("e1", "1"), ("e2", "2"), ("e3", "3")] {
        h.write(id, record, Op::Create(todo(record.parse().unwrap(), "x")))
            .unwrap();
    }
    let server = Event::new("todos", Op::Update(todo(1.0, "theirs"))).with_rev(Some(4));
    h.answer([Answer::Reject, Answer::Conflict(vec![server])]);
    h.engine.start(0);
    h.idle();
    assert!(h.pending().is_empty());
    assert_eq!(h.revision("1"), Some(5));
}

#[test]
fn a_probe_that_goes_through_releases_the_other_parked_writes() {
    let h = Harness::new(Options::default());
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.write("e2", "2", Op::Create(todo(2.0, "b"))).unwrap();
    h.answer([Answer::Reject, Answer::Reject, Answer::Reject]);
    h.engine.start(0);
    h.idle();
    assert_eq!(h.engine.parked_ids(), ["e1", "e2"]);
    h.engine.retry_rejected();
    h.idle();
    assert!(h.pending().is_empty());
    assert_eq!(h.pushes()[3..], [vec!["e1".to_string()], vec!["e2".into()]]);
}

#[test]
fn parked_writes_that_left_the_outbox_are_forgotten() {
    let h = Harness::new(Options::default());
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.answer([Answer::Reject]);
    h.engine.start(0);
    h.idle();
    let store = h.engine.store();
    let db = h.db.clone();
    h.runtime
        .block_on(async move { store.delete_events(&*db, &["e1"]).await })
        .unwrap();
    h.engine.notify_outbox_changed(&["todos"]);
    h.idle();
    assert!(h.engine.parked_ids().is_empty());
}

#[test]
fn discarding() {
    let h = Harness::new(Options::default());
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.answer([Answer::Reject]);
    h.engine.start(0);
    h.idle();
    // Not parked: nothing to do.
    h.discard("nope").unwrap();
    // A context that lost leadership keeps it.
    h.log.can_commit.set(false);
    assert!(h.discard("e1").unwrap_err().0.contains("no longer leads"));
    h.log.can_commit.set(true);
    h.db.fail_transactions.set(1);
    assert!(h.discard("e1").is_err());
    h.discard("e1").unwrap();
    assert!(h.pending().is_empty());
}

#[test]
fn a_context_that_lost_leadership_writes_nothing() {
    let h = Harness::new(Options {
        revisioned: true,
        ..Options::default()
    });
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.write("e2", "2", Op::Create(todo(2.0, "b"))).unwrap();
    h.engine.start(0);
    h.runtime.idle(0.0);
    h.log.can_commit.set(false);
    h.write("e3", "3", Op::Create(todo(3.0, "c"))).unwrap();
    let server = Event::new("todos", Op::Update(todo(3.0, "theirs"))).with_rev(Some(4));
    h.answer([
        Answer::Conflict(vec![server]),
        Answer::Reject,
        Answer::Accept,
    ]);
    h.engine.notify_outbox_changed(&["todos"]);
    h.idle();
    h.engine.retry_rejected();
    h.idle();
    h.sink().commit(vec![update(todo(9.0, "x"))], vec![], false);
    h.idle();
    assert!(h.engine.parked_ids().is_empty());
    assert_eq!(h.pending(), ["e3"]);
    assert!(!h.db.rows.borrow().contains_key("9"));
}

#[test]
fn failed_acknowledgements_fail_the_push() {
    let h = Harness::new(Options::default());
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.db.fail_transactions.set(1);
    h.answer([Answer::AcceptIgnoringAck]);
    h.engine.start(0);
    h.runtime.idle(10_000.0);
    assert!(h.log.has("error: transaction failed"));
    assert!(h.pending().is_empty());
}

#[test]
fn the_client_id_is_kept_with_the_outbox() {
    let runtime = Runtime::new();
    let db = Db::new();
    let h = Harness::on(runtime.clone(), db.clone(), Options::default());
    h.write("e1", "1", Op::Create(todo(1.0, "a"))).unwrap();
    h.engine.start(0);
    h.idle();
    h.write("e2", "2", Op::Create(todo(2.0, "b"))).unwrap();
    h.engine.notify_outbox_changed(&["todos"]);
    h.idle();
    h.engine.stop(0);
    let again = Harness::on(runtime, db.clone(), Options::default());
    again.write("e3", "3", Op::Create(todo(3.0, "c"))).unwrap();
    again.engine.start(0);
    again.idle();
    let store = again.engine.store();
    let id = again
        .runtime
        .block_on(async move { store.checkpoint(&*db, CLIENT_ID_KEY).await })
        .unwrap();
    assert_eq!(id.as_deref(), Some("generated-1"));
}

#[test]
fn merged_decisions_are_pushed() {
    let merged = todo(1.0, "merged");
    let h = Harness::new(Options {
        resolver: Some(Decision::Merge(merged.clone())),
        ..Options::default()
    });
    h.write("e1", "1", Op::Update(todo(1.0, "mine"))).unwrap();
    h.answer([Answer::Fail]);
    h.engine.start(0);
    h.runtime.idle(0.0);
    h.sink()
        .commit(vec![update(todo(1.0, "theirs"))], vec![], false);
    h.runtime.idle(10_000.0);
    assert_eq!(h.db.rows.borrow().get("1"), Some(&merged));
    assert_eq!(h.pushes().last().map(Vec::len), Some(1));
    assert!(h.pending().is_empty());
}

#[test]
fn composite_keys_are_looked_up_as_objects() {
    let keys = vec![KeyConfig::new(
        "members",
        PrimaryKey::Composite(vec!["org".into(), "user".into()]),
    )];
    let h = Harness::new(Options {
        resolver: Some(Decision::Remote),
        keys,
        ..Options::default()
    });
    let member = row(&[
        ("org", "o".into()),
        ("user", 1.0.into()),
        ("role", "admin".into()),
    ]);
    h.write_in("members", "e1", r#"["o",1]"#, Op::Update(member.clone()))
        .unwrap();
    h.answer([Answer::Fail]);
    h.engine.start(0);
    h.runtime.idle(0.0);
    h.sink().commit(
        vec![Event::new("members", Op::Update(member))],
        vec![],
        false,
    );
    h.idle();
    assert!(h.pending().is_empty());
}

#[test]
fn unreadable_remote_changes_fail_the_batch() {
    let h = Harness::new(Options::default());
    h.engine.start(0);
    h.idle();
    h.sink().commit(vec![update(Value::Null)], vec![], false);
    h.idle();
    assert!(h
        .log
        .has("error: ez_sync: a change's data must be an object"));
    h.sink()
        .commit(vec![update(row(&[("id", Value::Null)]))], vec![], false);
    h.idle();
    assert!(h.log.has("error: Collection \"todos\" needs a string or number value in its primary field \"id\", got null."));
    let keys = vec![KeyConfig::new("members", PrimaryKey::Composite(vec![]))];
    let h = Harness::new(Options {
        keys,
        ..Options::default()
    });
    h.engine.start(0);
    h.idle();
    h.sink().commit(
        vec![Event::new("members", Op::Update(row(&[])))],
        vec![],
        false,
    );
    h.idle();
    assert_eq!(
        h.log
            .count("error: Collection \"members\" needs distinct fields"),
        1
    );
}

#[test]
fn acknowledging_an_unreadable_event_fails() {
    /// Acknowledges an event without an object, then a delete of an unusable key.
    struct BadAck(Cell<u32>);
    impl Transport for BadAck {
        fn push<'a>(&'a self, request: PushRequest<'a>) -> LocalFuture<'a, Result<(), PushError>> {
            Box::pin(async move {
                self.0.set(self.0.get() + 1);
                let event = match self.0.get() {
                    1 => update(Value::Null),
                    _ => Event::new("todos", Op::Delete(true.into())),
                };
                // The acknowledgement records its failure for the push.
                let _ = request.ack.acknowledge(&[event]).await;
                Ok(())
            })
        }
        fn pull<'a>(
            &'a self,
            _: Vec<(String, String)>,
            _: PullSink,
        ) -> HostFuture<'a, Box<dyn Subscription>> {
            Box::pin(async { Err("no pulls".into()) })
        }
    }
    let runtime = Runtime::new();
    let db = Db::new();
    let log = Rc::new(Log::default());
    log.can_commit.set(true);
    let engine = Engine::new(EngineConfig {
        host: runtime.clone(),
        db: Rc::new(DbHandle(db.clone())),
        dialect: Dialect::Sqlite,
        observer: log.clone(),
        resolver: None,
        keys: vec![],
        channels: vec![ChannelConfig {
            name: "global".into(),
            collections: vec!["todos".into()],
            revisioned: vec![],
            transport: Rc::new(BadAck(Cell::new(0))),
        }],
    });
    let e = engine.clone();
    runtime
        .block_on(async move { e.initialize().await })
        .unwrap();
    let store = engine.store();
    let db2 = db.clone();
    let event = StoredEvent {
        id: "e1".into(),
        collection: "todos".into(),
        record_id: "1".into(),
        op: Op::Delete(1.0.into()),
        created_at: 1,
    };
    runtime
        .block_on(async move { store.append_events(&*db2, &[event]).await })
        .unwrap();
    engine.start(0);
    runtime.idle(1_000.0);
    assert!(log.has("error: ez_sync: a change's data must be an object"));
    assert!(log.count("error: Collection \"todos\"") >= 1);
    assert!(log.has("error: no pulls"));
    // A sink outlives its engine harmlessly.
    drop(engine);
}

#[test]
fn a_skipped_echo_above_the_acknowledged_revision_is_applied() {
    let h = Harness::new(Options {
        revisioned: true,
        ..Options::default()
    });
    h.write("e1", "1", Op::Create(todo(1.0, "mine"))).unwrap();
    h.answer([Answer::Fail]);
    h.engine.start(0);
    h.runtime.idle(0.0);
    // The echo of e1 (rev 1) arrives while e1 is pending: kept as skipped.
    h.sink().commit(
        vec![update(todo(1.0, "echo")).with_rev(Some(1))],
        vec![],
        false,
    );
    h.runtime.idle(0.0);
    // The server acknowledges without revisions: the echo is above the stored one.
    h.answer([Answer::AcceptWithoutRev]);
    h.runtime.idle(10_000.0);
    assert_eq!(h.db.rows.borrow().get("1"), Some(&todo(1.0, "echo")));
    assert_eq!(h.revision("1"), Some(1));
}

#[test]
fn a_push_conflict_without_revisions_keeps_the_event_skipped() {
    let h = Harness::new(Options::default());
    h.write("e1", "1", Op::Update(todo(1.0, "mine"))).unwrap();
    h.answer([Answer::Conflict(vec![update(todo(1.0, "theirs"))])]);
    h.engine.start(0);
    h.idle();
    // Local wins; once the write is acknowledged the skipped server state is applied.
    assert!(h.pending().is_empty());
    assert_eq!(h.db.rows.borrow().get("1"), Some(&todo(1.0, "theirs")));
}

#[test]
fn sinks_of_a_dropped_engine_do_nothing() {
    let h = Harness::new(Options::default());
    h.engine.start(0);
    h.idle();
    let sink = h.sink();
    let Harness { engine, script, .. } = h;
    drop(engine);
    script.borrow_mut().streams.clear();
    assert!(!sink.is_active());
    sink.commit(vec![], vec![], false);
    sink.error("gone".into());
}

#[test]
fn push_errors_from_host_errors() {
    assert_eq!(
        PushError::from(HostError::from("x")),
        PushError::Failed("x".into())
    );
}

/// Run `workflow` once to count its host calls, then once per call with that call failing.
/// Every run must end without panicking; what it leaves behind is not checked.
fn sweep(options: impl Fn() -> Options, workflow: impl Fn(&Harness)) {
    let h = Harness::new(options());
    let start = h.db.calls.get();
    workflow(&h);
    let calls = h.db.calls.get() - start;
    assert!(calls > 0);
    for k in 0..calls {
        let h = Harness::new(options());
        h.db.fail_at.set(Some(h.db.calls.get() + k));
        workflow(&h);
    }
}

#[test]
fn every_host_failure_of_a_push_is_survived() {
    sweep(
        || Options {
            revisioned: true,
            resolver: Some(Decision::Local),
            ..Options::default()
        },
        |h| {
            let _ = h.write("e1", "1", Op::Create(todo(1.0, "a")));
            let _ = h.write("e2", "2", Op::Create(todo(2.0, "b")));
            let _ = h.write("e3", "3", Op::Update(todo(3.0, "c")));
            let server = Event::new("todos", Op::Update(todo(3.0, "theirs"))).with_rev(Some(7));
            h.answer([
                Answer::AcceptThenReject(1),
                Answer::Reject,
                Answer::Conflict(vec![server]),
            ]);
            h.engine.start(0);
            h.runtime.idle(0.0);
            if let Some(sink) = h.script.borrow().streams.last() {
                sink.commit(
                    vec![update(todo(2.0, "echo")).with_rev(Some(1))],
                    vec![("todos".into(), "c".into())],
                    false,
                );
            }
            h.runtime.idle(0.0);
            h.engine.retry_rejected();
            h.runtime.idle(0.0);
            let _ = h.discard("e2");
            h.runtime.idle(20_000.0);
            h.engine.stop(0);
        },
    );
}

#[test]
fn every_host_failure_of_a_pull_is_survived() {
    sweep(
        || Options {
            revisioned: true,
            resolver: Some(Decision::Merge(todo(1.0, "merged"))),
            ..Options::default()
        },
        |h| {
            let _ = h.write("e1", "1", Op::Update(todo(1.0, "mine")));
            let _ = h.write("e2", "2", Op::Update(todo(2.0, "mine")));
            h.answer([Answer::Fail]);
            h.engine.start(0);
            h.runtime.idle(0.0);
            let changes = vec![
                update(todo(1.0, "theirs")).with_rev(Some(5)),
                update(todo(2.0, "echo")).with_rev(Some(1)),
                update(todo(3.0, "new")).with_rev(Some(1)),
                update(todo(3.0, "stale")).with_rev(Some(1)),
                Event::new("todos", Op::Delete(4.0.into())),
            ];
            if let Some(sink) = h.script.borrow().streams.last() {
                sink.commit(changes, vec![("todos".into(), "c".into())], false);
            }
            h.runtime.idle(20_000.0);
            h.engine.stop(0);
        },
    );
}

#[test]
fn every_host_failure_of_an_acknowledgement_is_survived() {
    sweep(
        || Options {
            revisioned: true,
            ..Options::default()
        },
        |h| {
            let _ = h.write("e1", "1", Op::Create(todo(1.0, "mine")));
            h.answer([Answer::Fail]);
            h.engine.start(0);
            h.runtime.idle(0.0);
            if let Some(sink) = h.script.borrow().streams.last() {
                sink.commit(
                    vec![update(todo(1.0, "echo")).with_rev(Some(1))],
                    vec![],
                    false,
                );
                // A later batch while the echo is kept.
                sink.commit(
                    vec![update(todo(2.0, "other")).with_rev(Some(1))],
                    vec![],
                    false,
                );
            }
            h.runtime.idle(0.0);
            h.answer([Answer::AcceptWithoutRev]);
            h.runtime.idle(10_000.0);
            h.engine.stop(0);
        },
    );
}

#[test]
fn every_host_failure_of_a_probe_is_survived() {
    sweep(Options::default, |h| {
        let _ = h.write("e1", "1", Op::Create(todo(1.0, "a")));
        let _ = h.write("e2", "2", Op::Create(todo(2.0, "b")));
        h.answer([Answer::Reject, Answer::Reject, Answer::Reject]);
        h.engine.start(0);
        h.runtime.idle(0.0);
        h.engine.retry_rejected();
        h.runtime.idle(0.0);
        h.engine.stop(0);
    });
}
