//! The Durable Object transport: pushes and pull streams over one WebSocket to an EzSync
//! Durable Object (`@ez-kits/sync-durable-object/server`), speaking the protocol of
//! `ezsync-protocol`. It mirrors the TypeScript adapter (`createDurableObjectSyncAdapter`),
//! except that pushes only go over an open socket: without one a push fails and is retried.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::rc::Rc;
use std::time::Duration;

use ezsync_core::engine::{
    LocalFuture, PullSink, PushError, PushRequest as EnginePush, Subscription, Transport,
};
use ezsync_core::host::{HostError, HostFuture};
use ezsync_core::key::coerce_record_id;
use ezsync_core::{Event, KeyConfig, Map, Op, PrimaryKey, Value};
use ezsync_protocol::{
    Change, Checkpoints, ClientMessage, ConflictRecord, EventType, PushEvent, PushReply,
    PushRequest, ServerMessage, CLOSE_SCOPE_DELETED, PING, PONG, SUBPROTOCOL,
};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{handshake::client::Request, Error as WsError, Message};

use crate::value::{from_core, to_core};

const PUSH_TIMEOUT: Duration = Duration::from_secs(30);
/// Room for a request around its events (`{"type":"push","requestId":…,"events":[]}`).
const ENVELOPE_BYTES: usize = 128;

fn host_error(error: impl std::fmt::Display) -> HostError {
    HostError(error.to_string())
}

type TokenFn = dyn Fn() -> HostFuture<'static, String>;

/// Where and how a client reaches its Durable Object; see
/// [`crate::ClientBuilder::durable_object`].
#[derive(Clone)]
pub struct DurableObject {
    url: String,
    token: Rc<TokenFn>,
    ping_interval: Duration,
    max_events: usize,
    max_bytes: usize,
}

impl DurableObject {
    /// The app's sync route as a WebSocket URL (`ws://` or, with the `tls` feature,
    /// `wss://`), and the token the app's Worker verifies, read on every connect and refresh.
    pub fn new(url: impl Into<String>, token: impl Fn() -> String + 'static) -> DurableObject {
        DurableObject::with_async_token(url, move || std::future::ready(Ok(token())))
    }

    /// [`DurableObject::new`] with a token that takes time to get, such as one an auth SDK
    /// refreshes over the network. An error fails the connection or push, which is retried.
    pub fn with_async_token<F>(
        url: impl Into<String>,
        token: impl Fn() -> F + 'static,
    ) -> DurableObject
    where
        F: Future<Output = Result<String, crate::Error>> + 'static,
    {
        DurableObject {
            url: url.into(),
            token: Rc::new(move || {
                let token = token();
                Box::pin(async move { token.await.map_err(|error| HostError(error.0)) })
            }),
            ping_interval: Duration::from_secs(30),
            max_events: 500,
            max_bytes: 1_000_000,
        }
    }

    /// How often to ping the open socket to keep it alive. Default: 30 s.
    pub fn ping_interval(mut self, interval: Duration) -> DurableObject {
        self.ping_interval = interval;
        self
    }

    /// Events and bytes per push request. Default: 500 events and 1,000,000 bytes.
    pub fn push_limits(mut self, events: usize, bytes: usize) -> DurableObject {
        self.max_events = events.max(1);
        self.max_bytes = bytes;
        self
    }
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
type Connected = (
    Socket,
    tokio_tungstenite::tungstenite::handshake::client::Response,
);

#[cfg(not(feature = "tls"))]
async fn connect(request: Request) -> Result<Connected, WsError> {
    tokio_tungstenite::connect_async(request).await
}

/// Names the crypto provider itself: rustls panics when an app's dependencies enable none, or
/// more than one. Ring adds far less to a phone app than aws-lc, and builds for every target
/// without extra tools; all it lacks is post-quantum key exchange.
#[cfg(feature = "tls")]
#[allow(deprecated)]
async fn connect(request: Request) -> Result<Connected, WsError> {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| WsError::Io(std::io::Error::other(error)))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let connector = tokio_tungstenite::Connector::Rustls(std::sync::Arc::new(config));
    tokio_tungstenite::connect_async_tls_with_config(request, None, false, Some(connector)).await
}

/// An open socket: messages out, and pushes waiting for their `push-result`.
struct Connection {
    out: mpsc::UnboundedSender<Message>,
    pending: RefCell<HashMap<String, oneshot::Sender<PushReply>>>,
    /// False from an `unauthenticated` message until the `auth` that answers it.
    authed: Cell<bool>,
}

impl Connection {
    fn send(&self, message: &ClientMessage) {
        let text = serde_json::to_string(message).unwrap_or_default();
        let _ = self.out.send(Message::text(text));
    }
}

type Live = Rc<RefCell<Option<Rc<Connection>>>>;

/// The transport a client builds from a [`DurableObject`].
pub(crate) struct DurableObjectTransport {
    config: DurableObject,
    keys: Rc<Vec<KeyConfig>>,
    live: Live,
    requests: Cell<u64>,
}

impl DurableObjectTransport {
    pub(crate) fn new(config: DurableObject, keys: Vec<KeyConfig>) -> DurableObjectTransport {
        DurableObjectTransport {
            config,
            keys: Rc::new(keys),
            live: Rc::default(),
            requests: Cell::new(0),
        }
    }
}

fn key_config(keys: &[KeyConfig], collection: &str) -> KeyConfig {
    keys.iter()
        .find(|config| config.collection == collection)
        .cloned()
        .unwrap_or_else(|| KeyConfig::new(collection, PrimaryKey::default()))
}

/// A record id read back as a key: a composite key's JSON array as an object of its fields.
fn key_of_id(keys: &KeyConfig, id: &str) -> Value {
    if let PrimaryKey::Composite(fields) = &keys.primary_key {
        if let Ok(Value::Array(values)) = Value::from_json(id) {
            if values.len() == fields.len() {
                return Value::Object(
                    fields
                        .iter()
                        .map(String::as_str)
                        .zip(values)
                        .collect::<Map>(),
                );
            }
        }
    }
    coerce_record_id(id)
}

/// A pulled change or conflict record as a core event: a live row upserts, a deleted one
/// deletes.
fn remote_event(
    keys: &[KeyConfig],
    collection: &str,
    id: &str,
    rev: u64,
    data: Option<&ezsync_protocol::Row>,
) -> Event {
    let op = match data {
        Some(row) => Op::Update(to_core(&serde_json::Value::Object(row.clone()))),
        None => Op::Delete(key_of_id(&key_config(keys, collection), id)),
    };
    Event::new(collection, op).with_rev(Some(rev))
}

fn change_event(keys: &[KeyConfig], change: &Change) -> Event {
    let data = change.data.as_ref().filter(|_| !change.deleted);
    remote_event(keys, &change.collection, &change.id, change.rev, data)
}

fn conflict_event(keys: &[KeyConfig], record: &ConflictRecord) -> Event {
    let data = record.data.as_ref().filter(|_| !record.deleted);
    remote_event(keys, &record.collection, &record.id, record.rev, data)
}

/// An outbox event as the server takes it.
fn push_event(keys: &[KeyConfig], event: &Event) -> Result<PushEvent, HostError> {
    let config = key_config(keys, &event.collection);
    let (kind, key, data) = match &event.op {
        Op::Create(data) => (EventType::Create, None, Some(data)),
        Op::Update(data) => (EventType::Update, None, Some(data)),
        Op::Delete(key) => (EventType::Delete, Some(key.clone()), None),
    };
    let key = match key {
        Some(key) => Some(key),
        None => data
            .and_then(Value::as_object)
            .map(|row| config.key_of(row))
            .transpose()
            .map_err(host_error)?
            .flatten(),
    };
    let row = match data.map(from_core) {
        Some(serde_json::Value::Object(row)) => Some(row),
        Some(_) => return Err("ez_sync: a change's data must be an object".into()),
        None => None,
    };
    Ok(PushEvent {
        event_id: event.event_id.clone().unwrap_or_default(),
        collection: event.collection.clone(),
        kind,
        id: config.record_id(key.as_ref()).map_err(host_error)?,
        data: row,
        rev: event.rev.unwrap_or(1),
        deleted_at: event.deleted_at.map(|at| at as u64),
    })
}

/// Splits events into requests within the limits, as `[start, end)` ranges; an event too
/// large for a request of its own gets a range of its own marked too large.
fn chunks(events: &[PushEvent], max_events: usize, max_bytes: usize) -> Vec<(usize, usize, bool)> {
    let mut out = Vec::new();
    let (mut start, mut bytes) = (0, ENVELOPE_BYTES);
    for (index, event) in events.iter().enumerate() {
        let size = serde_json::to_string(event).map_or(0, |text| text.len()) + 1;
        if ENVELOPE_BYTES + size > max_bytes {
            if index > start {
                out.push((start, index, false));
            }
            out.push((index, index + 1, true));
            (start, bytes) = (index + 1, ENVELOPE_BYTES);
            continue;
        }
        if index - start >= max_events || bytes + size > max_bytes {
            out.push((start, index, false));
            (start, bytes) = (index, ENVELOPE_BYTES);
        }
        bytes += size;
    }
    if events.len() > start {
        out.push((start, events.len(), false));
    }
    out
}

impl Transport for DurableObjectTransport {
    fn push<'a>(&'a self, request: EnginePush<'a>) -> LocalFuture<'a, Result<(), PushError>> {
        Box::pin(async move {
            let events = request
                .events
                .iter()
                .map(|event| push_event(&self.keys, event))
                .collect::<Result<Vec<_>, _>>()
                .map_err(PushError::Rejected)?;
            let limits = (self.config.max_events, self.config.max_bytes);
            for (start, end, too_large) in chunks(&events, limits.0, limits.1) {
                if too_large {
                    return Err(PushError::Rejected(
                        "The sync server rejected the push (too-large).".into(),
                    ));
                }
                let connection = self
                    .live
                    .borrow()
                    .clone()
                    .filter(|connection| connection.authed.get())
                    .ok_or_else(|| PushError::Failed("The sync socket is not open.".into()))?;
                self.requests.set(self.requests.get() + 1);
                let request_id = self.requests.get().to_string();
                let (answer, reply) = oneshot::channel();
                connection
                    .pending
                    .borrow_mut()
                    .insert(request_id.clone(), answer);
                connection.send(&ClientMessage::Push(PushRequest {
                    request_id: request_id.clone(),
                    client_id: Some(request.client_id.into()),
                    events: events[start..end].to_vec(),
                }));
                let reply = match tokio::time::timeout(PUSH_TIMEOUT, reply).await {
                    Ok(Ok(reply)) => reply,
                    Ok(Err(_)) => {
                        return Err(PushError::Failed(
                            "The sync socket closed before the push was answered.".into(),
                        ))
                    }
                    Err(_) => {
                        connection.pending.borrow_mut().remove(&request_id);
                        return Err(PushError::Failed("The push got no reply in time.".into()));
                    }
                };
                match reply {
                    PushReply::Applied(_) => request
                        .ack
                        .acknowledge(&request.events[start..end])
                        .await
                        .map_err(PushError::Failed)?,
                    PushReply::Conflict(records) => {
                        return Err(PushError::Conflict(
                            records
                                .iter()
                                .map(|record| conflict_event(&self.keys, record))
                                .collect(),
                        ))
                    }
                    PushReply::Rejected { code, .. } => {
                        return Err(PushError::Rejected(HostError(format!(
                            "The sync server rejected the push ({code})."
                        ))))
                    }
                    PushReply::Unauthenticated => {
                        let token = (self.config.token)().await.map_err(PushError::Failed)?;
                        connection.send(&ClientMessage::Auth { token });
                        return Err(PushError::Failed(
                            "The sync token expired; the push is retried with a fresh one.".into(),
                        ));
                    }
                }
            }
            Ok(())
        })
    }

    fn pull<'a>(
        &'a self,
        checkpoints: Vec<(String, String)>,
        sink: PullSink,
    ) -> HostFuture<'a, Box<dyn Subscription>> {
        Box::pin(async move {
            let mut saved: Checkpoints = self
                .keys
                .iter()
                .map(|keys| (keys.collection.clone(), None))
                .collect();
            for (collection, checkpoint) in checkpoints {
                // A checkpoint that isn't a number (another backend's) pulls everything once.
                saved.insert(collection, checkpoint.parse().ok());
            }
            let mut request = self
                .config
                .url
                .as_str()
                .into_client_request()
                .map_err(host_error)?;
            let protocols = format!("{SUBPROTOCOL}, {}", (self.config.token)().await?);
            request.headers_mut().insert(
                "Sec-WebSocket-Protocol",
                HeaderValue::from_str(&protocols).map_err(host_error)?,
            );
            let (socket, _) = connect(request).await.map_err(host_error)?;
            let (mut write, read) = socket.split();
            let (out, mut outgoing) = mpsc::unbounded_channel();
            let connection = Rc::new(Connection {
                out,
                pending: RefCell::default(),
                authed: Cell::new(true),
            });
            *self.live.borrow_mut() = Some(connection.clone());
            connection.send(&ClientMessage::Pull {
                checkpoints: saved.clone(),
                limit: None,
                count: None,
            });
            let ping = self.config.ping_interval;
            let writer = tokio::task::spawn_local(async move {
                let mut timer = tokio::time::interval_at(tokio::time::Instant::now() + ping, ping);
                loop {
                    let message = tokio::select! {
                        message = outgoing.recv() => match message {
                            Some(message) => message,
                            None => break,
                        },
                        _ = timer.tick() => Message::text(PING),
                    };
                    if write.send(message).await.is_err() {
                        break;
                    }
                }
                let _ = write.close().await;
            });
            let reader = tokio::task::spawn_local(
                Reader {
                    keys: self.keys.clone(),
                    token: self.config.token.clone(),
                    connection: connection.clone(),
                    live: self.live.clone(),
                    sink,
                    saved,
                    seen: BTreeMap::new(),
                    paging: true,
                }
                .run(read),
            );
            // The writer ends, closing the socket, once the connection's last sender is gone.
            drop(writer);
            Ok(Box::new(Stream {
                reader,
                connection,
                live: self.live.clone(),
            }) as Box<dyn Subscription>)
        })
    }
}

/// Forgets a socket that closed or was closed, failing its pushes: their events stay in the
/// outbox.
fn drop_connection(live: &Live, connection: &Rc<Connection>) {
    let mut slot = live.borrow_mut();
    if slot
        .as_ref()
        .is_some_and(|open| Rc::ptr_eq(open, connection))
    {
        *slot = None;
    }
    connection.pending.borrow_mut().clear();
}

/// An open pull stream.
struct Stream {
    reader: JoinHandle<()>,
    connection: Rc<Connection>,
    live: Live,
}

impl Subscription for Stream {
    fn close(self: Box<Self>) {
        drop_connection(&self.live, &self.connection);
        self.reader.abort();
    }
}

/// Reads what the server sends on one socket.
struct Reader {
    keys: Rc<Vec<KeyConfig>>,
    token: Rc<TokenFn>,
    connection: Rc<Connection>,
    live: Live,
    sink: PullSink,
    saved: Checkpoints,
    /// The highest `seq` of each collection seen in `changes`.
    seen: BTreeMap<String, u64>,
    /// A pull is in flight, until `caught-up`. `changes` doesn't say whether it's a page or a
    /// live commit, so meanwhile only a page that asks for more saves its checkpoint, and
    /// `caught-up` saves the highest seen.
    paging: bool,
}

impl Reader {
    async fn run(
        mut self,
        mut read: impl futures_util::Stream<Item = Result<Message, WsError>> + Unpin,
    ) {
        let error = loop {
            let message = match read.next().await {
                None => break HostError("The sync socket closed.".into()),
                Some(Err(error)) => break host_error(error),
                Some(Ok(message)) => message,
            };
            match message {
                Message::Text(text) if text.as_str() == PONG => {}
                Message::Text(text) => match serde_json::from_str::<ServerMessage>(text.as_str()) {
                    Ok(ServerMessage::Unauthenticated) => {
                        if let Err(error) = self.authenticate().await {
                            break error;
                        }
                    }
                    Ok(message) => self.handle(message),
                    Err(error) => break host_error(error),
                },
                Message::Close(frame) => {
                    let code = frame.map_or(1005, |frame| u16::from(frame.code));
                    break match code {
                        CLOSE_SCOPE_DELETED => "The sync scope was deleted.".into(),
                        code => HostError(format!("The sync socket closed ({code}).")),
                    };
                }
                _ => {}
            }
        };
        drop_connection(&self.live, &self.connection);
        self.sink.error(error);
    }

    fn send_pull(&self) {
        self.connection.send(&ClientMessage::Pull {
            checkpoints: self.saved.clone(),
            limit: None,
            count: None,
        });
    }

    fn commit(&mut self, changes: &[Change], checkpoints: &BTreeMap<String, u64>) {
        for (collection, seq) in checkpoints {
            self.saved.insert(collection.clone(), Some(*seq));
        }
        self.sink.commit(
            changes
                .iter()
                .map(|change| change_event(&self.keys, change))
                .collect(),
            checkpoints
                .iter()
                .map(|(collection, seq)| (collection.clone(), seq.to_string()))
                .collect(),
            false,
        );
    }

    /// Sends a fresh token. The server dropped the message it answered with `unauthenticated`;
    /// a pull in flight was that message, so ask again after `auth`.
    async fn authenticate(&mut self) -> Result<(), HostError> {
        self.connection.authed.set(false);
        let token = (self.token)().await?;
        self.connection.send(&ClientMessage::Auth { token });
        self.connection.authed.set(true);
        if self.paging {
            self.send_pull();
        }
        Ok(())
    }

    fn handle(&mut self, message: ServerMessage) {
        match message {
            ServerMessage::Changes {
                changes,
                checkpoints,
                has_more,
            } => {
                for (collection, seq) in &checkpoints {
                    let seen = self.seen.entry(collection.clone()).or_default();
                    *seen = (*seen).max(*seq);
                }
                let saved = match !self.paging || has_more {
                    true => checkpoints,
                    false => BTreeMap::new(),
                };
                self.commit(&changes, &saved);
                if has_more {
                    self.send_pull();
                }
            }
            ServerMessage::CaughtUp => {
                self.paging = false;
                let seen = self.seen.clone();
                self.commit(&[], &seen);
                self.sink.caught_up(None);
            }
            ServerMessage::Poke => {
                // A pull already in flight is answered after the poked commit.
                if !self.paging {
                    self.paging = true;
                    self.send_pull();
                }
            }
            ServerMessage::Count { collection, total } => self.sink.count(&collection, total),
            ServerMessage::PushResult { request_id, reply } => {
                if let Some(answer) = self.connection.pending.borrow_mut().remove(&request_id) {
                    let _ = answer.send(reply);
                }
            }
            // Answered by `authenticate`; never asked for; or reserved and not sent yet.
            ServerMessage::Unauthenticated
            | ServerMessage::Preview { .. }
            | ServerMessage::ResetRequired => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn keys() -> Vec<KeyConfig> {
        vec![
            KeyConfig::new("todos", PrimaryKey::Single("id".into())),
            KeyConfig::new("pairs", PrimaryKey::Composite(vec!["a".into(), "b".into()])),
        ]
    }

    #[test]
    fn record_ids_read_back_as_keys() {
        let todos = &keys()[0];
        let pairs = &keys()[1];
        assert_eq!(key_of_id(todos, "7"), Value::Number(7.0));
        assert_eq!(key_of_id(todos, "x"), Value::from("x"));
        assert_eq!(
            key_of_id(pairs, r#"["x",2]"#),
            to_core(&json!({"a": "x", "b": 2}))
        );
        assert_eq!(key_of_id(pairs, r#"["x"]"#), coerce_record_id(r#"["x"]"#));
    }

    #[test]
    fn push_events() {
        let create = Event::new(
            "pairs",
            Op::Create(to_core(&json!({"a": "x", "b": 2, "c": 1}))),
        )
        .with_event_id("e1")
        .with_rev(Some(3));
        let pushed = push_event(&keys(), &create).unwrap();
        assert_eq!(
            serde_json::to_value(&pushed).unwrap(),
            json!({"eventId": "e1", "collection": "pairs", "type": "create", "id": "[\"x\",2]", "data": {"a": "x", "b": 2, "c": 1}, "rev": 3})
        );
        let mut delete = Event::new("todos", Op::Delete(Value::Number(4.0))).with_event_id("e2");
        delete.deleted_at = Some(10.0);
        let pushed = push_event(&keys(), &delete).unwrap();
        assert_eq!(
            serde_json::to_value(&pushed).unwrap(),
            json!({"eventId": "e2", "collection": "todos", "type": "delete", "id": "4", "rev": 1, "deletedAt": 10})
        );
        let bad = Event::new("todos", Op::Update(Value::Array(vec![])));
        assert!(push_event(&keys(), &bad).is_err());
        let keyless = Event::new("todos", Op::Update(to_core(&json!({"title": "x"}))));
        assert!(push_event(&keys(), &keyless).is_err());
    }

    #[test]
    fn remote_events() {
        let change: Change = serde_json::from_value(
            json!({"collection": "todos", "id": "1", "seq": 5, "rev": 2, "deleted": false, "data": {"id": "1"}}),
        )
        .unwrap();
        assert_eq!(
            change_event(&keys(), &change),
            Event::new("todos", Op::Update(to_core(&json!({"id": "1"})))).with_rev(Some(2))
        );
        let record: ConflictRecord = serde_json::from_value(
            json!({"collection": "pairs", "id": "[\"x\",2]", "rev": 4, "deleted": true}),
        )
        .unwrap();
        assert_eq!(
            conflict_event(&keys(), &record),
            Event::new("pairs", Op::Delete(to_core(&json!({"a": "x", "b": 2})))).with_rev(Some(4))
        );
    }

    #[test]
    fn chunked_pushes() {
        let event = |n: usize| PushEvent {
            event_id: format!("e{n}"),
            collection: "todos".into(),
            kind: EventType::Create,
            id: n.to_string(),
            data: Some(json!({"body": "x".repeat(n)}).as_object().unwrap().clone()),
            rev: 1,
            deleted_at: None,
        };
        let events: Vec<_> = (1..=5).map(event).collect();
        assert_eq!(
            chunks(&events, 2, 1_000_000),
            [(0, 2, false), (2, 4, false), (4, 5, false)]
        );
        let big = vec![event(1), event(500), event(2)];
        assert_eq!(
            chunks(&big, 10, 400),
            [(0, 1, false), (1, 2, true), (2, 3, false)]
        );
        assert_eq!(chunks(&[event(500)], 10, 400), [(0, 1, true)]);
        assert_eq!(chunks(&events, 10, 330).len(), 3);
    }
}
