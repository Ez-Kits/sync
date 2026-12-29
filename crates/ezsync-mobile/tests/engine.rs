//! The engine as Swift and Kotlin call it: from other threads, with JSON and callbacks.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ezsync::protocol::{Change as WireChange, ClientMessage, PushReply, ServerMessage};
use ezsync_mobile::{
    open_engine, ChangeKind, Checkpoint, CollectionConfig, Conflict, ConflictResolver, Engine,
    EngineConfig, EngineEvent, EventListener, PullStream, PushBatch, PushFailure, Resolution,
    Server, ServerChange, SyncAdapter, SyncError, TokenProvider, Write,
};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::Message;

#[derive(Default)]
struct Events(Mutex<Vec<EngineEvent>>);

impl EventListener for Events {
    fn on_event(&self, event: EngineEvent) {
        self.0.lock().unwrap().push(event);
    }
}

impl Events {
    async fn until(&self, found: impl Fn(&EngineEvent) -> bool) {
        for _ in 0..500 {
            if self.0.lock().unwrap().iter().any(&found) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("never happened, only {:?}", self.0.lock().unwrap());
    }
}

fn durable_object(url: &str) -> Server {
    Server::DurableObject {
        collections: None,
        url: url.into(),
        tokens: Arc::new(Token),
    }
}

fn config(path: Option<&str>) -> EngineConfig {
    let collection = |name: &str, key: &[&str]| CollectionConfig {
        name: name.into(),
        key: key.iter().map(ToString::to_string).collect(),
        table: None,
    };
    EngineConfig {
        path: path.map(Into::into),
        collections: vec![
            collection("todos", &["id"]),
            collection("items", &["list", "position"]),
        ],
        migrations: vec![],
    }
}

async fn local(path: Option<&str>) -> Result<(Arc<Engine>, Arc<Events>), SyncError> {
    let events = Arc::new(Events::default());
    let engine = open_engine(config(path), events.clone(), None, vec![], None).await?;
    Ok((engine, events))
}

fn insert(collection: &str, row: &str) -> Write {
    Write::Insert {
        collection: collection.into(),
        row: row.into(),
    }
}

#[tokio::test]
async fn writes_reads_and_events() {
    let (engine, events) = local(None).await.unwrap();
    engine
        .write(vec![
            insert("todos", r#"{"id":"b","title":"second"}"#),
            insert("todos", r#"{"id":"a","title":"first"}"#),
            insert("items", r#"{"list":"l","position":2,"label":"milk"}"#),
        ])
        .await
        .unwrap();
    engine
        .write(vec![Write::Update {
            collection: "todos".into(),
            row: r#"{"id":"a","done":true}"#.into(),
        }])
        .await
        .unwrap();
    assert_eq!(
        engine.all("todos".into()).await.unwrap(),
        r#"[{"done":true,"id":"a","title":"first"},{"id":"b","title":"second"}]"#
    );
    let key = r#"{"list":"l","position":2}"#;
    assert_eq!(
        engine.get("items".into(), key.into()).await.unwrap(),
        Some(r#"{"label":"milk","list":"l","position":2}"#.into())
    );
    engine
        .write(vec![
            Write::Delete {
                collection: "todos".into(),
                key: r#""b""#.into(),
            },
            Write::DeleteRow {
                collection: "items".into(),
                row: r#"{"list":"l","position":2,"label":"milk"}"#.into(),
            },
        ])
        .await
        .unwrap();
    assert_eq!(engine.get("items".into(), key.into()).await.unwrap(), None);
    assert_eq!(engine.pending_count().await.unwrap(), 6);
    events
        .until(|event| {
            matches!(event, EngineEvent::LocalChanges { changes }
                if changes.len() == 2 && changes[1].kind == ChangeKind::Delete
                    && changes[1].record_id == r#"["l",2]"#)
        })
        .await;

    // Nothing of a failed transaction stays.
    let failed = engine
        .write(vec![
            insert("todos", r#"{"id":"c"}"#),
            insert("notes", r#"{"id":"c"}"#),
        ])
        .await
        .unwrap_err();
    assert!(failed.to_string().contains("\"notes\" is not a collection"));
    assert_eq!(
        engine.get("todos".into(), r#""c""#.into()).await.unwrap(),
        None
    );
    assert!(engine.write(vec![insert("todos", "{")]).await.is_err());

    // Without a server, syncing does nothing.
    engine.start();
    engine.pause();
    assert!(
        !engine
            .pull_state("todos".into())
            .await
            .unwrap()
            .unwrap()
            .available
    );
    assert_eq!(engine.pull_state("notes".into()).await.unwrap(), None);
}

#[tokio::test]
async fn one_engine_per_file_until_closed() {
    let folder = std::env::temp_dir().join(format!("ezsync-mobile-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join("app.db");
    let path = path.to_str().unwrap();
    let (engine, _) = local(Some(path)).await.unwrap();
    engine
        .write(vec![insert("todos", r#"{"id":"a"}"#)])
        .await
        .unwrap();
    let again = local(Some(path)).await.err().unwrap();
    assert!(again.to_string().contains("already open"), "{again}");

    engine.shutdown().await;
    engine.shutdown().await;
    assert!(engine.all("todos".into()).await.is_err());
    let (engine, _) = local(Some(path)).await.unwrap();
    assert_eq!(engine.all("todos".into()).await.unwrap(), r#"[{"id":"a"}]"#);
    assert_eq!(engine.pending_count().await.unwrap(), 1);

    // Dropping the last handle closes it too.
    drop(engine);
    let mut reopened = local(Some(path)).await;
    for _ in 0..200 {
        if reopened.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
        reopened = local(Some(path)).await;
    }
    reopened.unwrap().0.shutdown().await;

    // Every close waits for the file, not only the first one.
    for _ in 0..50 {
        let (engine, _) = local(Some(path)).await.unwrap();
        let mut first = std::pin::pin!(engine.shutdown());
        tokio::select! {
            biased;
            () = &mut first => {}
            () = std::future::ready(()) => {}
        }
        engine.shutdown().await;
    }

    // A failed open releases the file.
    let broken = folder.join("broken.db");
    std::fs::write(&broken, "not a database, but long enough to be read as one").unwrap();
    for _ in 0..2 {
        let error = local(broken.to_str()).await.err().unwrap();
        assert!(!error.to_string().contains("already open"), "{error}");
    }
    std::fs::remove_dir_all(folder).unwrap();
}

/// Serves pulls with one todo from "elsewhere", and takes the pushes that follow it.
async fn server() -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/sync", listener.local_addr().unwrap());
    let log: Arc<Mutex<Vec<String>>> = Arc::default();
    let seen = log.clone();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let seen = seen.clone();
            tokio::spawn(async move {
                let tokens = seen.clone();
                #[allow(clippy::result_large_err)]
                let callback = move |request: &Request, mut response: Response| {
                    let protocols = request.headers()["Sec-WebSocket-Protocol"]
                        .to_str()
                        .unwrap();
                    let (protocol, token) = protocols.split_once(", ").unwrap();
                    tokens.lock().unwrap().push(token.into());
                    let protocol = protocol.parse().unwrap();
                    response
                        .headers_mut()
                        .insert("Sec-WebSocket-Protocol", protocol);
                    Ok(response)
                };
                let mut socket = tokio_tungstenite::accept_hdr_async(socket, callback)
                    .await
                    .unwrap();
                while let Some(Ok(Message::Text(text))) = socket.next().await {
                    let replies = match serde_json::from_str(text.as_str()) {
                        Ok(ClientMessage::Pull { .. }) => {
                            let change: WireChange = serde_json::from_str(
                                r#"{"collection":"todos","id":"a","seq":1,"rev":2,"deleted":false,"data":{"id":"a","title":"elsewhere"}}"#,
                            )
                            .unwrap();
                            vec![
                                ServerMessage::Changes {
                                    changes: vec![change],
                                    checkpoints: [("todos".to_string(), 1)].into(),
                                    has_more: false,
                                },
                                ServerMessage::CaughtUp,
                            ]
                        }
                        Ok(ClientMessage::Push(request)) => {
                            let row = serde_json::to_string(&request.events[0].data).unwrap();
                            seen.lock().unwrap().push(row);
                            vec![ServerMessage::PushResult {
                                request_id: request.request_id,
                                reply: PushReply::Rejected {
                                    code: "forbidden".into(),
                                    index: 0,
                                },
                            }]
                        }
                        _ => vec![],
                    };
                    for reply in replies {
                        let text = serde_json::to_string(&reply).unwrap();
                        socket.send(Message::text(text)).await.unwrap();
                    }
                }
            });
        }
    });
    (url, log)
}

struct Merge;

impl ConflictResolver for Merge {
    fn resolve(&self, conflict: Conflict) -> Result<Resolution, SyncError> {
        assert_eq!(
            conflict.local.as_deref(),
            Some(r#"{"id":"a","title":"mine"}"#)
        );
        assert_eq!(
            conflict.remote.row.as_deref(),
            Some(r#"{"id":"a","title":"elsewhere"}"#)
        );
        Ok(Resolution::Merge {
            row: r#"{"id":"a","title":"merged"}"#.into(),
        })
    }
}

struct Token;

#[async_trait::async_trait]
impl TokenProvider for Token {
    async fn token(&self) -> Result<String, SyncError> {
        tokio::task::yield_now().await;
        Ok("secret".into())
    }
}

#[tokio::test]
async fn syncs_with_the_apps_callbacks() {
    let (url, log) = server().await;
    let folder = std::env::temp_dir().join(format!("ezsync-mobile-sync-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join("app.db");
    let path = path.to_str();
    let events = Arc::new(Events::default());
    let engine = open_engine(
        config(path),
        events.clone(),
        Some(Arc::new(Merge)),
        vec![durable_object(&url)],
        None,
    )
    .await
    .unwrap();
    engine
        .write(vec![insert("todos", r#"{"id":"a","title":"mine"}"#)])
        .await
        .unwrap();
    engine.start();
    events
        .until(|event| matches!(event, EngineEvent::RemoteChanges { .. }))
        .await;
    events
        .until(|event| matches!(event, EngineEvent::PullProgress { state, .. } if state.caught_up))
        .await;
    events
        .until(|event| matches!(event, EngineEvent::WriteRejected { reason, .. } if reason.contains("forbidden")))
        .await;
    assert_eq!(
        engine.all("todos".into()).await.unwrap(),
        r#"[{"id":"a","title":"merged"}]"#
    );
    assert_eq!(log.lock().unwrap()[0], "secret");
    let rejected = engine.rejected_ids().await.unwrap();
    assert_eq!(rejected.len(), 1);
    engine.retry_rejected();
    engine.push_now();
    engine.discard(rejected[0].clone()).await.unwrap();
    engine.shutdown().await;

    // Opened again, before it syncs: what was pulled can be shown, an empty collection not yet.
    let engine = open_engine(config(path), events, None, vec![durable_object(&url)], None)
        .await
        .unwrap();
    let state = engine.pull_state("todos".into()).await.unwrap().unwrap();
    assert!(state.available && !state.caught_up);
    assert_eq!(state.has_remote_data, Some(true));
    let state = engine.pull_state("items".into()).await.unwrap().unwrap();
    assert!(!state.available);
    engine.shutdown().await;
    std::fs::remove_dir_all(folder).unwrap();
}

/// A server of the app's own: refuses "bad" titles, and answers one push with a conflict.
#[derive(Default)]
struct Own {
    pushed: Mutex<Vec<String>>,
    checkpoints: Mutex<Vec<Vec<Checkpoint>>>,
    conflicted: AtomicBool,
    listening: Arc<AtomicBool>,
}

/// Notices when the pull is cancelled.
struct Listening(Arc<AtomicBool>);

impl Drop for Listening {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn save(collection: &str, row: &str, rev: Option<u64>) -> ServerChange {
    ServerChange::Save {
        collection: collection.into(),
        row: row.into(),
        rev,
    }
}

#[async_trait::async_trait]
impl SyncAdapter for Own {
    async fn pull(&self, stream: Arc<PullStream>) -> Result<(), SyncError> {
        assert_eq!(stream.collections(), ["todos"]);
        let checkpoints = stream.checkpoints();
        let first = checkpoints.is_empty();
        self.checkpoints.lock().unwrap().push(checkpoints);
        let unknown = stream.commit(vec![save("items", "{}", None)], vec![], false);
        assert!(unknown.unwrap_err().to_string().contains("does not sync"));
        assert!(stream
            .commit(vec![save("todos", "[]", None)], vec![], false)
            .is_err());
        assert!(stream
            .commit(vec![save("todos", "{", None)], vec![], false)
            .is_err());
        if first {
            stream.count("todos".into(), 2);
            stream.commit(
                vec![save("todos", r#"{"id":"p","title":"pulled"}"#, Some(1))],
                vec![],
                true,
            )?;
            stream.previewed("todos".into(), true);
            let changes = vec![
                save("todos", r#"{"id":"p","title":"pulled"}"#, Some(1)),
                save("todos", r#"{"id":"gone"}"#, Some(1)),
                ServerChange::Delete {
                    collection: "todos".into(),
                    key: r#""gone""#.into(),
                    rev: Some(2),
                },
            ];
            let checkpoint = Checkpoint {
                collection: "todos".into(),
                value: "one".into(),
            };
            stream.commit(changes, vec![checkpoint], false)?;
            // An error drops what is not saved yet, to be pulled again: let it be saved.
            tokio::time::sleep(Duration::from_millis(300)).await;
            return Err(SyncError::Failed {
                reason: "the connection broke".into(),
            });
        }
        stream.caught_up(None);
        self.listening.store(true, Ordering::SeqCst);
        let _listening = Listening(self.listening.clone());
        std::future::pending().await
    }

    async fn push(&self, batch: Arc<PushBatch>) -> Result<(), PushFailure> {
        assert!(!batch.client_id().is_empty());
        let writes = batch.writes();
        for write in &writes {
            let row = write.row.clone().unwrap_or_default();
            if row.contains("bad") {
                return Err(PushFailure::Rejected {
                    reason: "bad title".into(),
                });
            }
            if row.contains("fight") && !self.conflicted.swap(true, Ordering::SeqCst) {
                return Err(PushFailure::Conflict {
                    records: vec![save("todos", r#"{"id":"c","title":"theirs"}"#, Some(5))],
                });
            }
            self.pushed.lock().unwrap().push(format!(
                "{:?} {} {} {row} {:?}",
                write.kind, write.record_id, write.key, write.rev
            ));
            if write.record_id == "a" {
                batch.accept(vec![write.id.clone()]).await.unwrap();
            }
        }
        Ok(())
    }
}

/// Pulls once and is done; every push fails for now.
struct Once;

#[async_trait::async_trait]
impl SyncAdapter for Once {
    async fn pull(&self, stream: Arc<PullStream>) -> Result<(), SyncError> {
        stream.commit(
            vec![save("items", r#"{"list":"l","position":1}"#, None)],
            vec![],
            false,
        )
    }

    async fn push(&self, batch: Arc<PushBatch>) -> Result<(), PushFailure> {
        assert_eq!(batch.writes()[0].key, r#"{"list":"l","position":2}"#);
        Err(PushFailure::Failed {
            reason: "offline".into(),
        })
    }
}

fn custom(adapter: Arc<dyn SyncAdapter>, collections: Option<&[&str]>) -> Server {
    Server::Custom {
        collections: collections.map(|names| names.iter().map(ToString::to_string).collect()),
        keeps_revisions: true,
        adapter,
    }
}

#[tokio::test]
async fn syncs_through_adapters_of_the_app() {
    let own = Arc::new(Own::default());
    let events = Arc::new(Events::default());
    let servers = vec![
        custom(own.clone(), Some(&["todos"])),
        custom(Arc::new(Once), None),
    ];
    let engine = open_engine(config(None), events.clone(), None, servers, None)
        .await
        .unwrap();
    engine.start();
    let failed = |text: &'static str| move |event: &EngineEvent| matches!(event, EngineEvent::Failed { reason } if reason.contains(text));
    events.until(failed("the connection broke")).await;
    for name in ["todos", "items"] {
        events
            .until(|event| matches!(event, EngineEvent::PullProgress { collection, state } if collection == name && state.caught_up))
            .await;
    }
    assert_eq!(
        engine.all("todos".into()).await.unwrap(),
        r#"[{"id":"p","title":"pulled"}]"#
    );
    let checkpoint = Checkpoint {
        collection: "todos".into(),
        value: "one".into(),
    };
    assert_eq!(*own.checkpoints.lock().unwrap(), [vec![], vec![checkpoint]]);
    assert!(own.listening.load(Ordering::SeqCst));

    engine
        .write(vec![
            insert("todos", r#"{"id":"a","title":"mine"}"#),
            insert("todos", r#"{"id":"b","title":"bad"}"#),
            insert("todos", r#"{"id":"c","title":"fight"}"#),
            Write::Delete {
                collection: "todos".into(),
                key: r#""p""#.into(),
            },
            insert("items", r#"{"list":"l","position":2}"#),
        ])
        .await
        .unwrap();
    events.until(failed("offline")).await;
    events
        .until(|event| matches!(event, EngineEvent::WriteRejected { reason, .. } if reason == "bad title"))
        .await;
    // Left are the refused write, and the one whose server is away.
    for _ in 0..500 {
        if engine.pending_count().await.unwrap() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(engine.pending_count().await.unwrap(), 2);
    let pushed = own.pushed.lock().unwrap().clone();
    assert!(
        pushed.contains(&r#"Create a "a" {"id":"a","title":"mine"} Some(1)"#.into()),
        "{pushed:?}"
    );
    assert!(
        pushed.contains(&r#"Create c "c" {"id":"c","title":"fight"} Some(6)"#.into()),
        "{pushed:?}"
    );
    assert!(
        pushed.contains(&r#"Delete p "p"  Some(2)"#.into()),
        "{pushed:?}"
    );
    assert_eq!(
        pushed
            .iter()
            .filter(|write| write.starts_with("Create a"))
            .count(),
        1
    );

    // Pausing cancels the app's pull.
    engine.pause();
    for _ in 0..500 {
        if !own.listening.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!own.listening.load(Ordering::SeqCst));
    engine.shutdown().await;
}

#[tokio::test]
async fn each_collection_has_one_server() {
    let open = |servers| {
        open_engine(
            config(None),
            Arc::new(Events::default()),
            None,
            servers,
            None,
        )
    };
    let own = || custom(Arc::new(Once), None);
    let error = open(vec![own(), own()]).await.unwrap_err();
    assert!(error.to_string().contains("only one server"), "{error}");
    let named = |name| custom(Arc::new(Once), Some(&[name]));
    let error = open(vec![named("items"), named("items")])
        .await
        .unwrap_err();
    assert!(error.to_string().contains("two servers"), "{error}");
    let error = open(vec![named("notes")]).await.unwrap_err();
    assert!(error.to_string().contains("not a collection"), "{error}");
}
