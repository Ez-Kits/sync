//! The native client: typed collections, local writes, persistence, sync events, pause and
//! resume, and two clients syncing through an in-memory server.

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use ezsync::core::engine::{
    LocalFuture, PullSink, PushError, PushRequest, Subscription, Transport,
};
use ezsync::core::host::HostFuture;
use ezsync::core::{Event, Op, Value};
use ezsync::{
    to_core, Change, ChangeKind, Client, Collection, Error, PrimaryKey, Resolution, SyncEvent,
};
use serde::{Deserialize, Serialize};

#[derive(Collection, Serialize, Deserialize, Debug, Clone, PartialEq)]
#[ezsync(name = "todos")]
struct Todo {
    id: String,
    title: String,
    done: bool,
}

/// A composite key, the default name and a renamed field.
#[derive(Collection, Serialize, Deserialize, Debug, Clone, PartialEq)]
#[ezsync(key("listId", "position"))]
struct ListItem {
    #[serde(rename = "listId")]
    list_id: String,
    position: i64,
    label: String,
}

fn todo(id: &str, title: &str) -> Todo {
    Todo {
        id: id.into(),
        title: title.into(),
        done: false,
    }
}

/// Run a test on tokio's current thread with time paused, inside a `LocalSet`.
fn local<F: std::future::Future<Output = ()>>(test: F) {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap();
    tokio::task::LocalSet::new().block_on(&runtime, test);
}

async fn settle() {
    tokio::time::sleep(Duration::from_millis(1_000)).await;
}

/// A server in memory: a log of changes every client pulls, with revisions per record.
#[derive(Default)]
struct Log {
    changes: Vec<Event>,
    streams: Vec<(PullSink, usize)>,
    offline: bool,
    refuse: Option<String>,
}

#[derive(Clone, Default)]
struct Server(Rc<RefCell<Log>>);

impl Server {
    fn deliver(&self) {
        let mut log = self.0.borrow_mut();
        let total = log.changes.len();
        let changes = log.changes.clone();
        for (sink, seen) in &mut log.streams {
            if *seen < total && sink.is_active() {
                sink.commit(
                    changes[*seen..].to_vec(),
                    vec![("todos".into(), total.to_string())],
                    false,
                );
                *seen = total;
            }
        }
    }
}

struct Stream;

impl Subscription for Stream {
    fn close(self: Box<Self>) {}
}

impl Transport for Server {
    fn push<'a>(&'a self, request: PushRequest<'a>) -> LocalFuture<'a, Result<(), PushError>> {
        Box::pin(async move {
            {
                let log = self.0.borrow();
                if log.offline {
                    return Err(PushError::Failed("offline".into()));
                }
                if let Some(title) = &log.refuse {
                    let refused = request.events.iter().any(|event| match &event.op {
                        Op::Create(data) | Op::Update(data) => {
                            data.get("title").and_then(Value::as_str) == Some(title)
                        }
                        Op::Delete(_) => false,
                    });
                    if refused {
                        return Err(PushError::Rejected("permission-denied".into()));
                    }
                }
            }
            self.0.borrow_mut().changes.extend(
                request
                    .events
                    .iter()
                    .map(|event| Event::new(event.collection.clone(), event.op.clone())),
            );
            request
                .ack
                .acknowledge(request.events)
                .await
                .map_err(PushError::Failed)?;
            self.deliver();
            Ok(())
        })
    }

    fn pull<'a>(
        &'a self,
        checkpoints: Vec<(String, String)>,
        sink: PullSink,
    ) -> HostFuture<'a, Box<dyn Subscription>> {
        let seen = checkpoints
            .first()
            .and_then(|(_, checkpoint)| checkpoint.parse().ok())
            .unwrap_or(0);
        self.0.borrow_mut().streams.push((sink.clone(), seen));
        sink.caught_up(None);
        self.deliver();
        Box::pin(async { Ok(Box::new(Stream) as Box<dyn Subscription>) })
    }
}

#[test]
fn derive_names_and_keys() {
    assert_eq!(Todo::NAME, "todos");
    assert_eq!(Todo::KEY, ["id"]);
    assert_eq!(Todo::primary_key(), PrimaryKey::Single("id".into()));
    assert_eq!(ListItem::NAME, "list_item");
    assert_eq!(
        ListItem::primary_key(),
        PrimaryKey::Composite(vec!["listId".into(), "position".into()])
    );
}

#[test]
fn typed_writes_and_reads() {
    local(async {
        let client = Client::builder()
            .collection::<Todo>()
            .collection::<ListItem>()
            .build()
            .await
            .unwrap();
        let mut events = client.subscribe();
        let created = client.insert(&todo("b", "second")).await.unwrap();
        assert_eq!(created.kind, ChangeKind::Create);
        assert_eq!(created.record_id, "b");
        client.insert(&todo("a", "first")).await.unwrap();
        let mut done = todo("a", "first");
        done.done = true;
        client.update(&done).await.unwrap();
        assert_eq!(client.get::<Todo>("a").unwrap(), Some(done.clone()));
        assert_eq!(client.all::<Todo>().unwrap(), [done, todo("b", "second")]);
        let deleted = client.delete(&todo("b", "")).await.unwrap();
        assert_eq!(deleted.kind, ChangeKind::Delete);
        assert_eq!(deleted.data, None);
        assert_eq!(client.get::<Todo>("b").unwrap(), None);

        let item = ListItem {
            list_id: "l".into(),
            position: 2,
            label: "milk".into(),
        };
        let change = client.insert(&item).await.unwrap();
        assert_eq!(change.record_id, r#"["l",2]"#);
        let key = serde_json::json!({"listId": "l", "position": 2});
        assert_eq!(client.get::<ListItem>(&key).unwrap(), Some(item));

        // Without a transport nothing syncs, and every write waits in the outbox.
        client.start();
        assert!(!client.is_running());
        assert_eq!(client.pending_count().await.unwrap(), 5);
        assert!(matches!(
            events.try_recv().unwrap(),
            SyncEvent::LocalChanges(changes) if changes == [created]
        ));
    });
}

#[test]
fn several_writes_commit_together() {
    local(async {
        let client = Client::builder()
            .collection::<Todo>()
            .collection::<ListItem>()
            .build()
            .await
            .unwrap();
        let mut events = client.subscribe();
        let row = |json| Op::Create(ezsync::to_core(&json));
        let first = serde_json::json!({"id": "a", "title": "first", "done": false});
        let item = serde_json::json!({"listId": "l", "position": 1, "label": "milk"});
        let changes = client
            .write_all(vec![
                ("todos".into(), row(first.clone())),
                ("list_item".into(), row(item)),
                ("todos".into(), Op::Delete(Value::from("a"))),
            ])
            .await
            .unwrap();
        assert_eq!(changes.len(), 3);
        assert_eq!(client.all::<Todo>().unwrap(), []);
        assert_eq!(client.all::<ListItem>().unwrap().len(), 1);
        assert_eq!(client.pending_count().await.unwrap(), 3);
        // One event for the whole transaction.
        assert_eq!(events.try_recv().unwrap(), SyncEvent::LocalChanges(changes));
        assert!(events.try_recv().is_err());

        // One write that fails keeps the others out, wherever it is.
        for bad in [
            ("notes", row(first.clone())),
            ("todos", Op::Create(Value::Null)),
            ("todos", row(serde_json::json!({"title": "no key"}))),
        ] {
            let writes = vec![("todos".into(), row(first.clone())), (bad.0.into(), bad.1)];
            assert!(client.write_all(writes).await.is_err());
        }
        assert_eq!(client.all::<Todo>().unwrap(), []);
        assert_eq!(client.pending_count().await.unwrap(), 3);
        assert_eq!(client.write_all(vec![]).await.unwrap(), []);
        assert!(events.try_recv().is_err());
    });
}

#[test]
fn refused_writes() {
    local(async {
        let client = Client::builder()
            .collection::<Todo>()
            .build()
            .await
            .unwrap();
        assert_eq!(
            client
                .write("notes", Op::Create(Value::Null))
                .await
                .unwrap_err(),
            Error("ez_sync: \"notes\" is not a collection of this client".into())
        );
        assert_eq!(
            client
                .write("todos", Op::Create(Value::Null))
                .await
                .unwrap_err(),
            Error("ez_sync: a write's data must be an object".into())
        );
        // A row with no key fails in its transaction: nothing is written.
        let row = ezsync::to_core(&serde_json::json!({"title": "x"}));
        assert!(client.write("todos", Op::Create(row)).await.is_err());
        assert_eq!(client.pending_count().await.unwrap(), 0);
        assert_eq!(client.get::<Todo>(1).unwrap(), None);
        let bad = Client::builder()
            .dynamic_collection("broken", PrimaryKey::Composite(vec![]))
            .build()
            .await;
        assert!(bad.is_err());
    });
}

#[test]
fn rows_survive_a_restart() {
    let path = std::env::temp_dir().join(format!("ezsync-restart-{}.db", std::process::id()));
    let _ = std::fs::remove_file(&path);
    local(async {
        let client = Client::builder()
            .path(&path)
            .collection::<Todo>()
            .build()
            .await
            .unwrap();
        client.insert(&todo("1", "kept")).await.unwrap();
    });
    local(async {
        let client = Client::builder()
            .path(&path)
            .collection::<Todo>()
            .build()
            .await
            .unwrap();
        assert_eq!(client.all::<Todo>().unwrap(), [todo("1", "kept")]);
        assert_eq!(client.pending_count().await.unwrap(), 1);
    });
    let _ = std::fs::remove_file(&path);
}

#[test]
fn two_clients_sync() {
    local(async {
        let server = Server::default();
        let open = || {
            Client::builder()
                .collection::<Todo>()
                .transport(server.clone())
                .build()
        };
        let (a, b) = (open().await.unwrap(), open().await.unwrap());
        let mut seen = b.subscribe();
        a.start();
        b.start();
        assert!(a.is_running());
        a.insert(&todo("1", "from a")).await.unwrap();
        settle().await;
        assert_eq!(b.all::<Todo>().unwrap(), [todo("1", "from a")]);
        assert_eq!(a.pending_count().await.unwrap(), 0);
        let state = b.pull_state("todos").unwrap();
        assert!(state.caught_up && state.available);

        let mut remote = Vec::new();
        while let Ok(event) = seen.try_recv() {
            if let SyncEvent::RemoteChanges(changes) = event {
                remote.extend(changes);
            }
        }
        assert_eq!(
            remote,
            [Change {
                collection: "todos".into(),
                record_id: "1".into(),
                kind: ChangeKind::Create,
                data: Some(serde_json::json!({"id": "1", "title": "from a", "done": false})),
                rev: None,
            }]
        );

        // Paused, as in the background: writes wait, and go out on resume.
        b.pause();
        assert!(!b.is_running());
        b.insert(&todo("2", "from b")).await.unwrap();
        settle().await;
        assert_eq!(a.all::<Todo>().unwrap().len(), 1);
        b.resume();
        settle().await;
        assert_eq!(a.all::<Todo>().unwrap().len(), 2);
        a.pause();
        b.pause();
    });
}

#[test]
fn offline_refused_and_conflicting_writes() {
    local(async {
        let server = Server::default();
        let client = Client::builder()
            .collection::<Todo>()
            .transport(server.clone())
            .resolver(|conflict| {
                assert_eq!(conflict.remote.collection, "todos");
                let mut row = conflict.local.cloned().unwrap();
                row["done"] = true.into();
                Ok(Resolution::Merge(row))
            })
            .build()
            .await
            .unwrap();
        let mut events = client.subscribe();
        client.start();
        settle().await;

        server.0.borrow_mut().offline = true;
        client.insert(&todo("1", "a")).await.unwrap();
        settle().await;
        assert_eq!(client.pending_count().await.unwrap(), 1);
        server.0.borrow_mut().offline = false;
        client.push_now();
        settle().await;
        assert_eq!(client.pending_count().await.unwrap(), 0);

        server.0.borrow_mut().refuse = Some("bad".into());
        let refused = client.insert(&todo("2", "bad")).await.unwrap();
        settle().await;
        assert_eq!(client.parked().len(), 1);
        server.0.borrow_mut().refuse = None;
        client.retry_rejected();
        settle().await;
        assert!(client.parked().is_empty());

        server.0.borrow_mut().refuse = Some("worse".into());
        client.insert(&todo("3", "worse")).await.unwrap();
        settle().await;
        let parked = client.parked();
        client.discard(&parked[0]).await.unwrap();
        assert_eq!(client.pending_count().await.unwrap(), 0);

        // A remote change to a record with a pending write goes through the resolver.
        server.0.borrow_mut().offline = true;
        client.update(&todo("1", "local")).await.unwrap();
        server.0.borrow_mut().changes.push(Event::new(
            "todos",
            Op::Update(ezsync::to_core(
                &serde_json::json!({"id": "1", "title": "remote", "done": false}),
            )),
        ));
        server.deliver();
        settle().await;
        let mut merged = todo("1", "local");
        merged.done = true;
        assert_eq!(client.get::<Todo>("1").unwrap(), Some(merged));

        let mut kinds = Vec::new();
        while let Ok(event) = events.try_recv() {
            kinds.push(match event {
                SyncEvent::LocalChanges(_) => "local",
                SyncEvent::RemoteChanges(_) => "remote",
                SyncEvent::Synced => "synced",
                SyncEvent::Error(_) => "error",
                SyncEvent::PushRejected { collection, .. } => {
                    assert_eq!(collection, refused.collection);
                    "rejected"
                }
                SyncEvent::OutboxChanged => "outbox",
                SyncEvent::PullState { .. } => "pull",
            });
        }
        for kind in [
            "local", "remote", "synced", "error", "rejected", "outbox", "pull",
        ] {
            assert!(kinds.contains(&kind), "no {kind} event in {kinds:?}");
        }
        client.pause();
    });
}

#[test]
fn a_failing_resolver_fails_the_batch() {
    local(async {
        let server = Server::default();
        let client = Client::builder()
            .collection::<Todo>()
            .transport(server.clone())
            .resolver(|_| Err(Error("ask the user".into())))
            .build()
            .await
            .unwrap();
        let mut events = client.subscribe();
        client.start();
        server.0.borrow_mut().offline = true;
        client.insert(&todo("1", "local")).await.unwrap();
        server.0.borrow_mut().changes.push(Event::new(
            "todos",
            Op::Update(ezsync::to_core(
                &serde_json::json!({"id": "1", "title": "remote"}),
            )),
        ));
        server.deliver();
        settle().await;
        assert_eq!(client.get::<Todo>("1").unwrap(), Some(todo("1", "local")));
        let mut errors = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let SyncEvent::Error(error) = event {
                errors.push(error);
            }
        }
        assert!(errors.contains(&"ask the user".to_string()), "{errors:?}");
        drop(client);
    });
}

#[test]
fn resolutions_from_core_policies() {
    use ezsync::core::policy;
    assert_eq!(Resolution::from(policy::local_wins()), Resolution::Local);
    assert_eq!(Resolution::from(policy::remote_wins()), Resolution::Remote);
    assert_eq!(
        Resolution::from(ezsync::core::Decision::Merge(Value::Null)),
        Resolution::Merge(serde_json::Value::Null)
    );
    assert_eq!(Error("x".into()).to_string(), "x");
}

#[test]
fn unreadable_rows_and_databases() {
    let dir = std::env::temp_dir().join(format!("ezsync-unreadable-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("app.db");
    local(async {
        // A directory is no database.
        assert!(Client::builder().path(&dir).build().await.is_err());
        let client = Client::builder()
            .path(&path)
            .collection::<Todo>()
            .build()
            .await
            .unwrap();
        // A row that does not fit the type.
        let row = ezsync::to_core(&serde_json::json!({"id": "1", "title": 5}));
        client.write("todos", Op::Create(row)).await.unwrap();
        assert!(client.get::<Todo>("1").is_err());
        assert!(client.all::<Todo>().is_err());
        // A row that is not JSON.
        let raw = rusqlite::Connection::open(&path).unwrap();
        raw.execute("UPDATE ez_sync_rows SET data = 'nope'", ())
            .unwrap();
        assert!(client.get::<Todo>("1").is_err());
        assert!(client.all::<Todo>().is_err());
        assert!(client.update(&todo("1", "x")).await.is_err());
        assert_eq!(client.pending_count().await.unwrap(), 1);
        raw.execute("DROP TABLE ez_sync_rows", ()).unwrap();
        assert!(client.rows("todos").is_err());
    });
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn local_resolution_and_bad_pulls() {
    local(async {
        let server = Server::default();
        let client = Client::builder()
            .collection::<Todo>()
            .transport(server.clone())
            .resolver(|_| Ok(Resolution::Local))
            .build()
            .await
            .unwrap();
        let mut events = client.subscribe();
        client.start();
        server.0.borrow_mut().offline = true;
        client.insert(&todo("1", "local")).await.unwrap();
        server.0.borrow_mut().changes.extend([
            Event::new(
                "todos",
                Op::Update(ezsync::to_core(
                    &serde_json::json!({"id": "1", "title": "remote", "done": true}),
                )),
            ),
            Event::new("todos", Op::Update(Value::Null)),
        ]);
        server.deliver();
        settle().await;
        assert_eq!(client.get::<Todo>("1").unwrap(), Some(todo("1", "local")));
        let mut errors = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let SyncEvent::Error(error) = event {
                errors.push(error);
            }
        }
        assert!(!errors.is_empty());
        client.pause();
    });
}

#[test]
fn collections_with_their_own_transport() {
    local(async {
        let (todos, rest) = (Server::default(), Server::default());
        let builder = || {
            Client::builder()
                .collection::<Todo>()
                .collection::<ListItem>()
                .dynamic_collection("drafts", PrimaryKey::default())
        };
        let writes = || {
            let row = |json| Op::Create(to_core(&json));
            vec![
                (
                    "todos".into(),
                    row(serde_json::json!({"id": "a", "title": "x"})),
                ),
                (
                    ListItem::NAME.into(),
                    row(serde_json::json!({"listId": "l", "position": 1, "label": "x"})),
                ),
                ("drafts".into(), row(serde_json::json!({"id": "d"}))),
            ]
        };
        let pushed = |server: &Server| -> Vec<String> {
            let log = server.0.borrow();
            let names = log.changes.iter().map(|event| event.collection.clone());
            names.collect()
        };

        // Each gets its own collections, and `drafts` stays here.
        let client = builder()
            .transport_for(["todos"], todos.clone(), false)
            .transport_for([ListItem::NAME], rest.clone(), true)
            .build()
            .await
            .unwrap();
        client.write_all(writes()).await.unwrap();
        assert_eq!(client.pending_count().await.unwrap(), 2);
        client.start();
        settle().await;
        assert_eq!(pushed(&todos), ["todos"]);
        assert_eq!(pushed(&rest), [ListItem::NAME]);
        assert_eq!(client.pending_count().await.unwrap(), 0);
        assert_eq!(client.rows("drafts").unwrap().len(), 1);
        client.pause();

        // The client's transport takes what is left.
        let (todos, rest) = (Server::default(), Server::default());
        let client = builder()
            .transport(rest.clone())
            .transport_for(["todos"], todos.clone(), false)
            .build()
            .await
            .unwrap();
        client.start();
        client.write_all(writes()).await.unwrap();
        settle().await;
        assert_eq!(pushed(&todos), ["todos"]);
        assert_eq!(pushed(&rest), [ListItem::NAME, "drafts"]);

        let error = |builder: ezsync::ClientBuilder| async {
            builder.build().await.err().unwrap().to_string()
        };
        let twice = builder()
            .transport_for(["todos"], todos.clone(), false)
            .transport_for(["todos"], todos.clone(), false);
        assert!(error(twice).await.contains("two servers"));
        let unknown = builder().transport_for(["notes"], todos.clone(), false);
        assert!(error(unknown).await.contains("not a collection"));
    });
}
