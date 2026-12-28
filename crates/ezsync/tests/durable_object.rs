//! The Durable Object transport against a scripted WebSocket server: paging, live commits,
//! pokes, push replies, token refresh and closes. `packages/sync-durable-object/tests-native`
//! runs it against the real object.

#![cfg(feature = "durable-object")]

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use ezsync::protocol::{
    AppliedEvent, Change, ClientMessage, ConflictRecord, PushReply, ServerMessage, PING, PONG,
};
use ezsync::{Client, Collection, DurableObject, SyncEvent};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

#[derive(Collection, Serialize, Deserialize, Debug, Clone, PartialEq)]
#[ezsync(name = "todos")]
struct Todo {
    id: String,
    title: String,
}

fn local<F: std::future::Future<Output = ()>>(test: F) {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    tokio::task::LocalSet::new().block_on(&runtime, test);
}

/// What the server does with one received message.
enum Reply {
    Send(ServerMessage),
    Raw(Message),
}

type Script = Rc<RefCell<dyn FnMut(usize, ClientMessage) -> Vec<Reply>>>;

/// A WebSocket server: each connection answers messages with `script(connection, message)`;
/// `push` sends to the latest connection. Records the subprotocol header of each.
struct Server {
    url: String,
    protocols: Rc<RefCell<Vec<String>>>,
    received: Rc<RefCell<Vec<ClientMessage>>>,
    push: Rc<RefCell<Option<mpsc::UnboundedSender<Message>>>>,
    pings: Rc<RefCell<usize>>,
}

impl Server {
    async fn start(script: Script) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/sync", listener.local_addr().unwrap());
        let protocols = Rc::new(RefCell::new(Vec::new()));
        let received = Rc::new(RefCell::new(Vec::new()));
        let push = Rc::new(RefCell::new(None));
        let pings = Rc::new(RefCell::new(0));
        let server = Server {
            url,
            protocols: protocols.clone(),
            received: received.clone(),
            push: push.clone(),
            pings: pings.clone(),
        };
        tokio::task::spawn_local(async move {
            let mut connections = 0;
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let protocols = protocols.clone();
                let header = |request: &tokio_tungstenite::tungstenite::handshake::server::Request,
                              mut response: tokio_tungstenite::tungstenite::handshake::server::Response| {
                    let value = request
                        .headers()
                        .get("Sec-WebSocket-Protocol")
                        .map(|value| value.to_str().unwrap().to_string())
                        .unwrap_or_default();
                    protocols.borrow_mut().push(value);
                    response
                        .headers_mut()
                        .insert("Sec-WebSocket-Protocol", "ezsync".parse().unwrap());
                    Ok(response)
                };
                let socket = tokio_tungstenite::accept_hdr_async(stream, header)
                    .await
                    .unwrap();
                let index = connections;
                connections += 1;
                let (mut write, mut read) = socket.split();
                let (out, mut outgoing) = mpsc::unbounded_channel::<Message>();
                *push.borrow_mut() = Some(out.clone());
                tokio::task::spawn_local(async move {
                    while let Some(message) = outgoing.recv().await {
                        let close = matches!(message, Message::Close(_));
                        if write.send(message).await.is_err() || close {
                            break;
                        }
                    }
                });
                let script = script.clone();
                let received = received.clone();
                let pings = pings.clone();
                tokio::task::spawn_local(async move {
                    while let Some(Ok(message)) = read.next().await {
                        let Message::Text(text) = message else {
                            continue;
                        };
                        if text.as_str() == PING {
                            *pings.borrow_mut() += 1;
                            let _ = out.send(Message::text(PONG));
                            continue;
                        }
                        let message: ClientMessage = serde_json::from_str(text.as_str()).unwrap();
                        received.borrow_mut().push(message.clone());
                        let replies = (script.borrow_mut())(index, message);
                        for reply in replies {
                            let _ = out.send(match reply {
                                Reply::Send(message) => {
                                    Message::text(serde_json::to_string(&message).unwrap())
                                }
                                Reply::Raw(message) => message,
                            });
                        }
                    }
                });
            }
        });
        server
    }

    fn send(&self, message: Message) {
        let _ = self.push.borrow().as_ref().unwrap().send(message);
    }
}

fn change(id: &str, seq: u64, title: Option<&str>) -> Change {
    Change {
        collection: "todos".into(),
        id: id.into(),
        seq,
        // A record's revision grows with each change; the log's position will do.
        rev: seq,
        deleted: title.is_none(),
        data: title.map(|title| {
            serde_json::json!({"id": id, "title": title})
                .as_object()
                .unwrap()
                .clone()
        }),
    }
}

fn page(changes: Vec<Change>, seq: u64, has_more: bool) -> Reply {
    Reply::Send(ServerMessage::Changes {
        changes,
        checkpoints: [("todos".to_string(), seq)].into(),
        has_more,
    })
}

#[track_caller]
fn until(mut check: impl FnMut() -> bool) -> impl std::future::Future<Output = ()> {
    let caller = std::panic::Location::caller();
    async move {
        for _ in 0..200 {
            if check() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("timed out at {caller}");
    }
}

async fn client(server: &Server) -> Client {
    Client::builder()
        .collection::<Todo>()
        .durable_object(
            DurableObject::new(server.url.as_str(), || "secret".into())
                .ping_interval(Duration::from_millis(50))
                .push_limits(2, 1_000_000),
        )
        .build()
        .await
        .unwrap()
}

#[test]
fn pages_live_commits_and_pokes() {
    local(async {
        let script: Script = Rc::new(RefCell::new(|_, message| match message {
            ClientMessage::Pull { checkpoints, .. } => match checkpoints["todos"] {
                None => vec![page(vec![change("1", 1, Some("a"))], 1, true)],
                Some(1) => vec![
                    page(vec![change("2", 2, Some("b"))], 2, false),
                    Reply::Send(ServerMessage::Count {
                        collection: "todos".into(),
                        total: 2,
                    }),
                    Reply::Send(ServerMessage::CaughtUp),
                ],
                Some(_) => vec![
                    page(vec![change("1", 4, None)], 4, false),
                    Reply::Send(ServerMessage::CaughtUp),
                ],
            },
            _ => vec![],
        }));
        let server = Server::start(script).await;
        let client = client(&server).await;
        client.start();
        until(|| {
            client
                .pull_state("todos")
                .is_some_and(|state| state.caught_up)
        })
        .await;
        assert_eq!(client.all::<Todo>().unwrap().len(), 2);
        assert_eq!(server.protocols.borrow()[0], "ezsync, secret");

        // A live commit, then a poke that pulls again from the saved checkpoint.
        server.send(Message::text(
            serde_json::to_string(&ServerMessage::Changes {
                changes: vec![change("3", 3, Some("c"))],
                checkpoints: [("todos".to_string(), 3)].into(),
                has_more: false,
            })
            .unwrap(),
        ));
        until(|| client.all::<Todo>().unwrap().len() == 3).await;
        server.send(Message::text(
            serde_json::to_string(&ServerMessage::Poke).unwrap(),
        ));
        until(|| client.get::<Todo>("1").unwrap().is_none()).await;
        let pulls: Vec<_> = server
            .received
            .borrow()
            .iter()
            .filter_map(|message| match message {
                ClientMessage::Pull { checkpoints, .. } => Some(checkpoints["todos"]),
                _ => None,
            })
            .collect();
        assert_eq!(pulls, [None, Some(1), Some(3)]);
        // Messages it never asked for are ignored; pings keep the socket open.
        server.send(Message::text(
            serde_json::to_string(&ServerMessage::Preview { changes: vec![] }).unwrap(),
        ));
        server.send(Message::Binary(vec![1].into()));
        until(|| *server.pings.borrow() > 0).await;
        assert_eq!(client.all::<Todo>().unwrap().len(), 2);
        client.pause();
    });
}

#[test]
fn push_replies() {
    local(async {
        let pushes = Rc::new(RefCell::new(0));
        let count = pushes.clone();
        let script: Script = Rc::new(RefCell::new(move |_, message| match message {
            ClientMessage::Pull { .. } => vec![Reply::Send(ServerMessage::CaughtUp)],
            ClientMessage::Push(request) => {
                *count.borrow_mut() += 1;
                let n = *count.borrow();
                let reply = match n {
                    // A refused token: the client refreshes it and pushes again.
                    1 => PushReply::Unauthenticated,
                    // Another device wrote record 1 first.
                    2 => PushReply::Conflict(vec![ConflictRecord {
                        collection: "todos".into(),
                        id: "1".into(),
                        rev: 5,
                        data: Some(
                            serde_json::json!({"id": "1", "title": "theirs"})
                                .as_object()
                                .unwrap()
                                .clone(),
                        ),
                        deleted: false,
                    }]),
                    _ if request.events.iter().any(|event| {
                        event.data.as_ref().and_then(|data| data["title"].as_str()) == Some("bad")
                    }) =>
                    {
                        PushReply::Rejected {
                            index: 0,
                            code: "invalid-argument".into(),
                        }
                    }
                    _ => PushReply::Applied(
                        request
                            .events
                            .iter()
                            .map(|event| AppliedEvent {
                                event_id: event.event_id.clone(),
                                rev: event.rev,
                            })
                            .collect(),
                    ),
                };
                vec![Reply::Send(ServerMessage::PushResult {
                    request_id: request.request_id,
                    reply,
                })]
            }
            _ => vec![],
        }));
        let server = Server::start(script).await;
        let client = client(&server).await;
        let mut events = client.subscribe();
        client.start();
        until(|| {
            client
                .pull_state("todos")
                .is_some_and(|state| state.caught_up)
        })
        .await;
        for id in ["1", "2", "3"] {
            client
                .insert(&Todo {
                    id: id.into(),
                    title: "mine".into(),
                })
                .await
                .unwrap();
        }
        let pending = || {
            let client = client.clone();
            async move { client.pending_count().await.unwrap() }
        };
        for _ in 0..500 {
            if pending().await == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(pending().await, 0);
        assert!(server
            .received
            .borrow()
            .iter()
            .any(|message| matches!(message, ClientMessage::Auth { token } if token == "secret")));
        // Chunks of two events: the three writes took two requests at least.
        let sizes: Vec<usize> = server
            .received
            .borrow()
            .iter()
            .filter_map(|message| match message {
                ClientMessage::Push(request) => Some(request.events.len()),
                _ => None,
            })
            .collect();
        assert!(sizes.iter().all(|size| *size <= 2), "{sizes:?}");

        client
            .insert(&Todo {
                id: "4".into(),
                title: "bad".into(),
            })
            .await
            .unwrap();
        until(|| !client.parked().is_empty()).await;
        let mut rejected = None;
        while let Ok(event) = events.try_recv() {
            if let SyncEvent::PushRejected { error, .. } = event {
                rejected = Some(error);
            }
        }
        assert_eq!(
            rejected.as_deref(),
            Some("The sync server rejected the push (invalid-argument).")
        );
        client.pause();
    });
}

#[test]
fn closes_and_errors_reconnect() {
    local(async {
        let script: Script = Rc::new(RefCell::new(|connection, message| match message {
            ClientMessage::Pull { .. } => match connection {
                // An expired token, then the scope deleted.
                0 => vec![Reply::Send(ServerMessage::Unauthenticated)],
                1 => vec![Reply::Raw(Message::Close(Some(CloseFrame {
                    code: CloseCode::from(4410),
                    reason: "".into(),
                })))],
                2 => vec![Reply::Raw(Message::text("not json"))],
                3 => vec![Reply::Raw(Message::Close(None))],
                _ => vec![Reply::Send(ServerMessage::CaughtUp)],
            },
            ClientMessage::Auth { .. } => vec![Reply::Raw(Message::Close(Some(CloseFrame {
                code: CloseCode::from(4001),
                reason: "".into(),
            })))],
            _ => vec![],
        }));
        let server = Server::start(script).await;
        let client = client(&server).await;
        let mut events = client.subscribe();
        client.start();
        let mut errors = Vec::new();
        for _ in 0..2_000 {
            while let Ok(event) = events.try_recv() {
                if let SyncEvent::Error(error) = event {
                    errors.push(error);
                }
            }
            if client
                .pull_state("todos")
                .is_some_and(|state| state.caught_up)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(client.pull_state("todos").unwrap().caught_up, "{errors:?}");
        for expected in [
            "The sync socket closed (4001).",
            "The sync scope was deleted.",
            "The sync socket closed (1005).",
        ] {
            assert!(errors.iter().any(|error| error == expected), "{errors:?}");
        }
        assert!(
            errors.iter().any(|error| error.contains("expected")),
            "{errors:?}"
        );
        client.pause();

        // Nothing listens here: the connect fails and is retried.
        let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/sync", closed.local_addr().unwrap());
        drop(closed);
        let offline = Client::builder()
            .collection::<Todo>()
            .durable_object(DurableObject::new(url, || "secret".into()))
            .build()
            .await
            .unwrap();
        let mut events = offline.subscribe();
        offline.start();
        offline
            .insert(&Todo {
                id: "1".into(),
                title: "x".into(),
            })
            .await
            .unwrap();
        let mut errors = Vec::new();
        until(|| {
            while let Ok(event) = events.try_recv() {
                if let SyncEvent::Error(error) = event {
                    errors.push(error);
                }
            }
            errors
                .iter()
                .any(|error| error == "The sync socket is not open.")
                && errors.len() > 1
        })
        .await;
        offline.pause();
        let bad = Client::builder()
            .collection::<Todo>()
            .durable_object(DurableObject::new("not a url", || "secret".into()))
            .build()
            .await
            .unwrap();
        let mut events = bad.subscribe();
        bad.start();
        let mut failed = false;
        until(|| {
            while let Ok(event) = events.try_recv() {
                failed |= matches!(event, SyncEvent::Error(_));
            }
            failed
        })
        .await;
        bad.pause();
    });
}

/// The first error of a client on `durable_object`.
#[cfg(feature = "tls")]
async fn first_error(durable_object: DurableObject) -> String {
    let client = Client::builder()
        .collection::<Todo>()
        .durable_object(durable_object)
        .build()
        .await
        .unwrap();
    let mut events = client.subscribe();
    client.start();
    let error = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let SyncEvent::Error(error) = events.recv().await.unwrap() {
                return error;
            }
        }
    });
    let error = error.await.expect("an error in time");
    client.pause();
    error
}

#[test]
fn tokens_that_take_time() {
    local(async {
        // The first token fails, the next is refused, and the refresh is accepted.
        let script: Script = Rc::new(RefCell::new(|_, message| match message {
            ClientMessage::Pull { .. } => vec![Reply::Send(ServerMessage::CaughtUp)],
            ClientMessage::Push(request) => vec![Reply::Send(ServerMessage::PushResult {
                request_id: request.request_id,
                reply: PushReply::Unauthenticated,
            })],
            _ => vec![],
        }));
        let server = Server::start(script).await;
        let calls = Rc::new(RefCell::new(0));
        let counted = calls.clone();
        let token = move || {
            *counted.borrow_mut() += 1;
            let call = *counted.borrow();
            async move {
                tokio::time::sleep(Duration::from_millis(5)).await;
                match call {
                    1 => Err(ezsync::Error("signed out".into())),
                    call => Ok(format!("token-{call}")),
                }
            }
        };
        let client = Client::builder()
            .collection::<Todo>()
            .durable_object(DurableObject::with_async_token(server.url.as_str(), token))
            .build()
            .await
            .unwrap();
        let mut events = client.subscribe();
        client.start();
        client
            .insert(&Todo {
                id: "1".into(),
                title: "x".into(),
            })
            .await
            .unwrap();
        let mut errors = Vec::new();
        until(|| {
            while let Ok(event) = events.try_recv() {
                if let SyncEvent::Error(error) = event {
                    errors.push(error);
                }
            }
            server.received.borrow().iter().any(
                |message| matches!(message, ClientMessage::Auth { token } if token == "token-3"),
            )
        })
        .await;
        assert!(errors.contains(&"signed out".to_string()), "{errors:?}");
        assert!(server.protocols.borrow()[0].ends_with("token-2"));
        client.pause();
    });
}

#[cfg(feature = "tls")]
#[test]
fn secure_urls_start_a_tls_handshake() {
    local(async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("wss://{}/sync", listener.local_addr().unwrap());
        let hello = tokio::task::spawn_local(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut first = [0];
            tokio::io::AsyncReadExt::read_exact(&mut socket, &mut first)
                .await
                .unwrap();
            first[0]
        });
        let error = first_error(DurableObject::new(url, || "secret".into())).await;
        // 22 is a TLS handshake record; the server hangs up on it.
        assert_eq!(hello.await.unwrap(), 22);
        assert!(!error.is_empty());
    });
}
