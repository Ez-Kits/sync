//! The engine as Swift and Kotlin call it: from other threads, with JSON and callbacks.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ezsync::protocol::{Change as ServerChange, ClientMessage, PushReply, ServerMessage};
use ezsync_mobile::{
    open_engine, ChangeKind, CollectionConfig, Conflict, ConflictResolver, Engine, EngineConfig,
    EngineEvent, EventListener, Resolution, SyncError, TokenProvider, Write,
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

fn config(path: Option<&str>, url: Option<String>) -> EngineConfig {
    let collection = |name: &str, key: &[&str]| CollectionConfig {
        name: name.into(),
        key: key.iter().map(ToString::to_string).collect(),
    };
    EngineConfig {
        path: path.map(Into::into),
        collections: vec![
            collection("todos", &["id"]),
            collection("items", &["list", "position"]),
        ],
        url,
    }
}

async fn local(path: Option<&str>) -> Result<(Arc<Engine>, Arc<Events>), SyncError> {
    let events = Arc::new(Events::default());
    let engine = open_engine(config(path, None), events.clone(), None, None).await?;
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
                            let change: ServerChange = serde_json::from_str(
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
        config(path, Some(url.clone())),
        events.clone(),
        Some(Arc::new(Merge)),
        Some(Arc::new(Token)),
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
    let engine = open_engine(config(path, Some(url)), events, None, None)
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
