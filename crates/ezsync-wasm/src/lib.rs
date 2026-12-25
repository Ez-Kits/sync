//! The core compiled to WebAssembly. The TypeScript package wraps these bindings and keeps
//! every type the app sees hand-written, so the bindings themselves stay untyped and small:
//! structured values cross as JSON text.
//!
//! The engine runs on one JavaScript host object, which the TypeScript side builds from the
//! app's storage, transports and callbacks. Its methods, all of them required:
//!
//! - `now(): number`, `randomId(): string`, `sleep(ms): Promise<void>`.
//! - `query(sql, paramsJson): Promise<rowsJson>` outside a transaction. Rows are arrays of
//!   cells in column order.
//! - `transaction(run): Promise<void>`: opens a transaction, calls `run(tx)` and commits when
//!   the promise it returns resolves (rolls back when it rejects). `tx` has `query` like the
//!   host, `apply(eventJson): Promise<void>` and `get(collection, keyJson): Promise<rowJson |
//!   undefined>` for the app's tables.
//! - `push(channel, eventsJson, clientId, ack): Promise<string | undefined>`: resolves with
//!   nothing when the server took the events (each acknowledged through `ack.acknowledge`),
//!   or with `{"rejected": message}`, `{"failed": message}` or `{"conflict": [events]}`. A
//!   rejection is a failure to retry, or a refusal to park when the error has `permanent: true`.
//! - `pull(channel, checkpointsJson, sink): Promise<{ close(): void }>`.
//! - `resolve(remoteJson, localJson | undefined): Promise<decisionJson>`, only called when the
//!   config says `resolver: true`. A decision is `"local"`, `"remote"` or `{"data": row}`.
//! - Reports: `syncError(error)`, `syncSuccess()`, `pushRejected(eventJson, error)`,
//!   `outboxChanged()`, `pullState(collection, eventJson)`, `remoteCommitted(eventsJson)` and
//!   `canCommit(): boolean`.
//!
//! A rejected promise fails the operation with the error's message. The error itself is what
//! reaches the host again (in a rejection or a report), so the app's error classes survive.

extern crate alloc;

use alloc::rc::Rc;
use core::cell::RefCell;
use core::future::Future;
use core::pin::Pin;
use core::task::{Poll, Waker};

use ezsync_core::engine::{
    self, Acknowledger, ChannelConfig, Database, EngineConfig, LocalFuture, Observer, PullSink,
    PushError, PushRequest, Resolver, Subscription, Transaction, Transport, TxBody,
};
use ezsync_core::host::{Dialect, Executor, HostError, HostFuture, Param, Row};
use ezsync_core::pull_state::PullEvent;
use ezsync_core::store::{Scope, StoredEvent};
use ezsync_core::{reconcile, Decision, Event, KeyConfig, Map, Op, PrimaryKey, RecordKey, Value};
use js_sys::{Function, Promise};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;

/// The `ez_sync_*` schema version the core reads and writes.
#[wasm_bindgen(js_name = schemaVersion)]
pub fn schema_version() -> u32 {
    ezsync_core::SCHEMA_VERSION
}

fn primary_key(value: &Value) -> PrimaryKey {
    match value {
        Value::Array(fields) => PrimaryKey::Composite(
            fields
                .iter()
                .map(|f| f.as_str().unwrap_or_default().into())
                .collect(),
        ),
        field => PrimaryKey::Single(field.as_str().unwrap_or("id").into()),
    }
}

fn parse(json: &str) -> Result<Value, HostError> {
    Value::from_json(json).map_err(|e| HostError(e.to_string()))
}

std::thread_local! {
    /// Errors the host raised, newest last. When the core fails with one, the object itself
    /// goes back to the host, so the app's error classes survive the trip through the core.
    static RAISED: RefCell<Vec<(String, JsValue)>> = const { RefCell::new(Vec::new()) };
}

/// How many raised errors [`RAISED`] keeps.
const RAISED_KEPT: usize = 16;

/// The error the host raised with this message, or a new `Error` for one the core raised.
fn js_error(error: HostError) -> JsValue {
    RAISED
        .with_borrow(|raised| {
            let found = raised.iter().rev().find(|(message, _)| *message == error.0);
            found.map(|(_, raised)| raised.clone())
        })
        .unwrap_or_else(|| js_sys::Error::new(&error.0).into())
}

/// The outbox record id of `key_json` in a collection keyed by `primary_field_json` (a field
/// name or an array of them). Throws the TypeScript client's `TypeError` message on a bad key.
#[wasm_bindgen(js_name = recordId)]
pub fn record_id(
    collection: &str,
    primary_field_json: &str,
    key_json: Option<String>,
) -> Result<String, JsValue> {
    let primary_key = primary_key(&parse(primary_field_json).map_err(js_error)?);
    let key = key_json
        .as_deref()
        .map(parse)
        .transpose()
        .map_err(js_error)?;
    KeyConfig::new(collection, primary_key)
        .record_id(key.as_ref())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Where a remote event stands (`reconcile::classify`): 0 stale, 1 apply, 2 echo, 3 conflict.
#[wasm_bindgen]
pub fn classify(rev: Option<f64>, stored_rev: f64, pending: u32, push_conflict: bool) -> u8 {
    reconcile::classify(
        rev.map(|rev| rev as u64),
        stored_rev as u64,
        pending as usize,
        push_conflict,
    ) as u8
}

#[wasm_bindgen]
extern "C" {
    /// The host object described at the top of this file.
    #[derive(Clone)]
    pub type JsHost;
    #[wasm_bindgen(method)]
    fn now(this: &JsHost) -> f64;
    #[wasm_bindgen(method, js_name = randomId)]
    fn random_id(this: &JsHost) -> String;
    #[wasm_bindgen(method)]
    fn sleep(this: &JsHost, ms: u32) -> Promise;
    #[wasm_bindgen(method)]
    fn transaction(this: &JsHost, run: &Function) -> Promise;
    #[wasm_bindgen(method)]
    fn push(this: &JsHost, channel: u32, events: &str, client_id: &str, ack: Ack) -> Promise;
    #[wasm_bindgen(method)]
    fn pull(this: &JsHost, channel: u32, checkpoints: &str, sink: Sink) -> Promise;
    #[wasm_bindgen(method)]
    fn resolve(this: &JsHost, remote: &str, local: Option<String>) -> Promise;
    #[wasm_bindgen(method, js_name = syncError)]
    fn sync_error(this: &JsHost, error: &JsValue);
    #[wasm_bindgen(method, js_name = syncSuccess)]
    fn sync_success(this: &JsHost);
    #[wasm_bindgen(method, js_name = pushRejected)]
    fn push_rejected(this: &JsHost, event: &str, error: &JsValue);
    #[wasm_bindgen(method, js_name = outboxChanged)]
    fn outbox_changed(this: &JsHost);
    #[wasm_bindgen(method, js_name = pullState)]
    fn pull_state(this: &JsHost, collection: &str, event: &str);
    #[wasm_bindgen(method, js_name = remoteCommitted)]
    fn remote_committed(this: &JsHost, events: &str);
    #[wasm_bindgen(method, js_name = canCommit)]
    fn can_commit(this: &JsHost) -> bool;

    /// Anything with `query(sql, paramsJson): Promise<rowsJson>`: the host or a transaction.
    #[derive(Clone)]
    pub type JsSql;
    #[wasm_bindgen(method)]
    fn query(this: &JsSql, sql: &str, params: &str) -> Promise;

    /// A transaction's handle, passed to `run`.
    pub type JsTx;
    #[wasm_bindgen(method)]
    fn apply(this: &JsTx, event: &str) -> Promise;
    #[wasm_bindgen(method)]
    fn get(this: &JsTx, collection: &str, key: &str) -> Promise;

    /// What `pull` resolves with.
    type JsSubscription;
    #[wasm_bindgen(method)]
    fn close(this: &JsSubscription);
}

/// A rejection as the core sees it: the error's `message`, the string itself, or a fallback.
/// The error is kept for [`js_error`].
fn host_error(error: JsValue) -> HostError {
    let message = match error.dyn_ref::<js_sys::Error>() {
        Some(error) => error.message().into(),
        None => error.as_string().unwrap_or_else(|| "unknown error".into()),
    };
    RAISED.with_borrow_mut(|raised| {
        if raised.len() == RAISED_KEPT {
            raised.remove(0);
        }
        raised.push((message.clone(), error));
    });
    HostError(message)
}

async fn wait(promise: Promise) -> Result<JsValue, HostError> {
    JsFuture::from(promise).await.map_err(host_error)
}

async fn wait_json(promise: Promise) -> Result<Option<Value>, HostError> {
    match wait(promise).await?.as_string() {
        Some(json) => parse(&json).map(Some),
        None => Ok(None),
    }
}

fn params_json(params: &[Param]) -> String {
    Value::Array(
        params
            .iter()
            .map(|param| match param {
                Param::Null => Value::Null,
                Param::Int(n) => Value::Number(*n as f64),
                Param::Text(text) => Value::String(text.clone()),
            })
            .collect(),
    )
    .to_json()
}

impl Executor for JsSql {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(async move {
            let rows = wait_json(JsSql::query(self, sql, &params_json(params))).await?;
            match rows {
                Some(Value::Array(rows)) => Ok(rows
                    .into_iter()
                    .map(|row| match row {
                        Value::Array(cells) => cells,
                        cell => alloc::vec![cell],
                    })
                    .collect()),
                _ => Ok(Vec::new()),
            }
        })
    }
}

struct Host(JsHost);

impl engine::Host for Host {
    fn spawn(&self, task: LocalFuture<'static, ()>) {
        wasm_bindgen_futures::spawn_local(task);
    }
    fn sleep(&self, ms: u32) -> LocalFuture<'static, ()> {
        let promise = self.0.sleep(ms);
        Box::pin(async move {
            let _ = JsFuture::from(promise).await;
        })
    }
    fn now(&self) -> f64 {
        self.0.now()
    }
    fn random_id(&self) -> String {
        self.0.random_id()
    }
}

struct Tx(JsSql);

impl Transaction for Tx {
    fn sql(&self) -> &dyn Executor {
        &self.0
    }
    fn apply<'a>(&'a self, event: &'a Event) -> HostFuture<'a, ()> {
        Box::pin(async move {
            let tx: &JsTx = self.0.unchecked_ref();
            wait(tx.apply(&event.to_value().to_json())).await?;
            Ok(())
        })
    }
    fn get<'a>(&'a self, collection: &'a str, key: &'a Value) -> HostFuture<'a, Option<Value>> {
        Box::pin(async move {
            let tx: &JsTx = self.0.unchecked_ref();
            wait_json(tx.get(collection, &key.to_json())).await
        })
    }
}

/// A transaction the host opened and holds until the engine settles `done`.
struct Opened {
    tx: JsSql,
    resolve: Function,
    reject: Function,
}

#[derive(Default)]
struct Opening {
    opened: Option<Opened>,
    waker: Option<Waker>,
}

struct Db(JsHost);

impl Database for Db {
    fn sql(&self) -> &dyn Executor {
        self.0.unchecked_ref::<JsSql>()
    }

    // The host's transaction calls `run`, whose promise holds the transaction open; the body
    // runs here, in the engine's own future, and settles that promise when it ends.
    fn transaction<'a>(&'a self, mut body: TxBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async move {
            let opening = Rc::new(RefCell::new(Opening::default()));
            let shared = opening.clone();
            let run = Closure::<dyn FnMut(JsValue) -> Promise>::new(move |tx: JsValue| {
                let shared = shared.clone();
                Promise::new(&mut |resolve, reject| {
                    let mut opening = shared.borrow_mut();
                    opening.opened = Some(Opened {
                        tx: tx.clone().unchecked_into(),
                        resolve,
                        reject,
                    });
                    if let Some(waker) = opening.waker.take() {
                        waker.wake();
                    }
                })
            });
            let mut done = JsFuture::from(self.0.transaction(run.as_ref().unchecked_ref()));
            let opened = core::future::poll_fn(|cx| {
                if let Some(opened) = opening.borrow_mut().opened.take() {
                    return Poll::Ready(Ok(opened));
                }
                if let Poll::Ready(result) = core::pin::Pin::new(&mut done).poll(cx) {
                    // Settled without running the body: it failed to open.
                    return Poll::Ready(Err(result.map_or_else(host_error, |_| {
                        HostError::from("ez_sync: the transaction ended before it ran")
                    })));
                }
                opening.borrow_mut().waker = Some(cx.waker().clone());
                Poll::Pending
            })
            .await?;
            let result = body(Rc::new(Tx(opened.tx))).await;
            match &result {
                Ok(()) => opened.resolve.call0(&JsValue::UNDEFINED),
                Err(error) => opened
                    .reject
                    .call1(&JsValue::UNDEFINED, &js_error(error.clone())),
            }
            .map_err(host_error)?;
            let committed = done.await.map(|_| ()).map_err(host_error);
            drop(run);
            result.and(committed)
        })
    }
}

/// Acknowledges pushed events; handed to the host's `push`.
#[wasm_bindgen]
pub struct Ack(Acknowledger);

#[wasm_bindgen]
impl Ack {
    /// Remove events the server durably accepted (a JSON array) from the outbox.
    pub fn acknowledge(&self, events_json: String) -> Promise {
        let ack = self.0.clone();
        promise(async move {
            let events = events_from_json(&events_json)?;
            ack.acknowledge(&events).await?;
            Ok(JsValue::UNDEFINED)
        })
    }
}

/// Where a pull stream delivers; handed to the host's `pull`.
#[wasm_bindgen]
pub struct Sink(PullSink);

#[wasm_bindgen]
impl Sink {
    /// Whether deliveries are still applied.
    #[wasm_bindgen(js_name = isActive)]
    pub fn is_active(&self) -> bool {
        self.0.is_active()
    }

    /// A batch of changes (a JSON array) and the checkpoints to save with it (a JSON object
    /// of collection to serialized checkpoint).
    pub fn commit(
        &self,
        changes_json: &str,
        checkpoints_json: &str,
        preview: bool,
    ) -> Result<(), JsValue> {
        let changes = events_from_json(changes_json).map_err(js_error)?;
        let checkpoints = match parse(checkpoints_json).map_err(js_error)? {
            Value::Object(map) => map
                .iter()
                .map(|(collection, value)| {
                    let text = match value {
                        Value::String(text) => text.clone(),
                        other => other.to_json(),
                    };
                    (String::from(collection), text)
                })
                .collect(),
            _ => Vec::new(),
        };
        self.0.commit(changes, checkpoints, preview);
        Ok(())
    }

    /// The stream failed: it is closed and opened again from the saved checkpoints. `error` is
    /// reported through `syncError` as it is.
    pub fn error(&self, error: JsValue) {
        self.0.error(host_error(error));
    }

    /// The backend's current state of `collections` (default: the stream's) was delivered.
    #[wasm_bindgen(js_name = caughtUp)]
    pub fn caught_up(&self, collections: Option<Vec<String>>) {
        self.0.caught_up(collections);
    }

    /// A preview of `collection` was delivered.
    pub fn previewed(&self, collection: &str, has_data: bool) {
        self.0.previewed(collection, has_data);
    }

    /// How many changes the stream's full pull of `collection` delivers.
    pub fn count(&self, collection: &str, total: f64) {
        self.0.count(collection, total as u64);
    }
}

fn events_from_json(json: &str) -> Result<Vec<Event>, HostError> {
    match parse(json)? {
        Value::Array(items) => items
            .iter()
            .map(|item| {
                Event::from_value(item)
                    .ok_or_else(|| HostError("ez_sync: an event is not readable".into()))
            })
            .collect(),
        _ => Err(HostError("ez_sync: events must be an array".into())),
    }
}

fn events_json(events: &[Event]) -> String {
    Value::Array(events.iter().map(Event::to_value).collect()).to_json()
}

/// Whether a push failure says it is permanent (`permanent: true`, as `PushRejectedError`).
fn is_permanent(error: &JsValue) -> bool {
    error.is_object()
        && js_sys::Reflect::get(error, &JsValue::from_str("permanent"))
            .is_ok_and(|permanent| permanent == JsValue::TRUE)
}

struct Channel {
    host: JsHost,
    index: u32,
}

struct Closer(JsSubscription);

impl Subscription for Closer {
    fn close(self: Box<Self>) {
        self.0.close();
    }
}

impl Transport for Channel {
    fn push<'a>(&'a self, request: PushRequest<'a>) -> LocalFuture<'a, Result<(), PushError>> {
        Box::pin(async move {
            let promise = self.host.push(
                self.index,
                &events_json(request.events),
                request.client_id,
                Ack(request.ack.clone()),
            );
            let result = match JsFuture::from(promise).await {
                Ok(result) => result,
                // A refusal sending the same events again would meet too (`permanent: true`).
                Err(error) if is_permanent(&error) => {
                    return Err(PushError::Rejected(host_error(error)));
                }
                Err(error) => return Err(PushError::Failed(host_error(error))),
            };
            let Some(failure) = result.as_string().map(|json| parse(&json)).transpose()? else {
                return Ok(());
            };
            let message = |value: &Value| HostError(value.as_str().unwrap_or_default().into());
            if let Some(reason) = failure.get("rejected") {
                return Err(PushError::Rejected(message(reason)));
            }
            if let Some(Value::Array(events)) = failure.get("conflict") {
                let events = events.iter().filter_map(Event::from_value).collect();
                return Err(PushError::Conflict(events));
            }
            Err(PushError::Failed(message(
                failure.get("failed").unwrap_or(&Value::Null),
            )))
        })
    }

    fn pull<'a>(
        &'a self,
        checkpoints: Vec<(String, String)>,
        sink: PullSink,
    ) -> HostFuture<'a, Box<dyn Subscription>> {
        Box::pin(async move {
            let map: Map = checkpoints
                .into_iter()
                .map(|(collection, checkpoint)| (collection, Value::String(checkpoint)))
                .collect();
            let promise = self
                .host
                .pull(self.index, &Value::Object(map).to_json(), Sink(sink));
            let subscription = wait(promise).await?;
            Ok(Box::new(Closer(subscription.unchecked_into())) as Box<dyn Subscription>)
        })
    }
}

struct Report(JsHost);

impl Observer for Report {
    fn sync_error(&self, error: &HostError) {
        self.0.sync_error(&js_error(error.clone()));
    }
    fn sync_success(&self) {
        self.0.sync_success();
    }
    fn push_rejected(&self, event: &Event, error: &HostError) {
        self.0
            .push_rejected(&event.to_value().to_json(), &js_error(error.clone()));
    }
    fn outbox_changed(&self) {
        self.0.outbox_changed();
    }
    fn pull_state(&self, collection: &str, event: &PullEvent) {
        let mut map = Map::new();
        let kind = match event {
            PullEvent::Started => "started",
            PullEvent::Stopped => "stopped",
            PullEvent::Committed { count, at } => {
                map.insert("count", Value::Number(*count as f64));
                map.insert("at", Value::Number(*at));
                "committed"
            }
            PullEvent::Previewed { has_data } => {
                map.insert("hasData", Value::Bool(*has_data));
                "previewed"
            }
            PullEvent::Count { total } => {
                map.insert("total", Value::Number(*total as f64));
                "count"
            }
            PullEvent::CaughtUp { at } => {
                map.insert("at", Value::Number(*at));
                "caughtUp"
            }
        };
        map.insert("type", Value::from(kind));
        self.0.pull_state(collection, &Value::Object(map).to_json());
    }
    fn remote_committed(&self, events: &[Event]) {
        self.0.remote_committed(&events_json(events));
    }
    fn can_commit(&self) -> bool {
        self.0.can_commit()
    }
}

struct Resolve(JsHost);

impl Resolver for Resolve {
    fn resolve<'a>(
        &'a self,
        remote: &'a Event,
        local: Option<&'a Value>,
    ) -> HostFuture<'a, Decision> {
        Box::pin(async move {
            let promise = self
                .0
                .resolve(&remote.to_value().to_json(), local.map(Value::to_json));
            match wait_json(promise).await? {
                Some(Value::String(side)) if side == "remote" => Ok(Decision::Remote),
                Some(Value::String(side)) if side == "local" => Ok(Decision::Local),
                Some(decision) => match decision.get("data") {
                    Some(data) => Ok(Decision::Merge(data.clone())),
                    None => Err(
                        "ez_sync: a resolver must return \"local\", \"remote\" or { data }".into(),
                    ),
                },
                None => {
                    Err("ez_sync: a resolver must return \"local\", \"remote\" or { data }".into())
                }
            }
        })
    }
}

fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_str().map(String::from))
            .collect(),
        _ => Vec::new(),
    }
}

/// The sync engine over a JavaScript host.
#[wasm_bindgen]
pub struct Engine {
    engine: engine::Engine,
}

#[wasm_bindgen]
impl Engine {
    /// An engine, stopped. `config_json`:
    /// `{ dialect: "sqlite" | "postgres", resolver?: boolean, keys?: [{ collection, primaryKey }],
    /// channels: [{ name, collections, revisioned? }] }`, where `primaryKey` is a field or an
    /// array of them.
    #[wasm_bindgen(constructor)]
    pub fn new(host: JsHost, config_json: &str) -> Result<Engine, JsValue> {
        let config = parse(config_json).map_err(js_error)?;
        let dialect = match config.get("dialect").and_then(Value::as_str) {
            Some("postgres") => Dialect::Postgres,
            _ => Dialect::Sqlite,
        };
        let keys = match config.get("keys") {
            Some(Value::Array(keys)) => keys
                .iter()
                .map(|key| {
                    KeyConfig::new(
                        key.get("collection")
                            .and_then(Value::as_str)
                            .unwrap_or_default(),
                        primary_key(key.get("primaryKey").unwrap_or(&Value::Null)),
                    )
                })
                .collect(),
            _ => Vec::new(),
        };
        let channels = match config.get("channels") {
            Some(Value::Array(channels)) => channels
                .iter()
                .enumerate()
                .map(|(index, channel)| ChannelConfig {
                    name: channel
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("global")
                        .into(),
                    collections: string_list(channel.get("collections")),
                    revisioned: string_list(channel.get("revisioned")),
                    transport: Rc::new(Channel {
                        host: host.clone(),
                        index: index as u32,
                    }),
                })
                .collect(),
            _ => Vec::new(),
        };
        let resolver = matches!(config.get("resolver"), Some(Value::Bool(true)))
            .then(|| Rc::new(Resolve(host.clone())) as Rc<dyn Resolver>);
        let engine = engine::Engine::new(EngineConfig {
            host: Rc::new(Host(host.clone())),
            db: Rc::new(Db(host.clone())),
            dialect,
            observer: Rc::new(Report(host.clone())),
            resolver,
            keys,
            channels,
        });
        Ok(Engine { engine })
    }

    /// Create the `ez_sync_*` tables when missing.
    pub fn initialize(&self) -> Promise {
        let engine = self.engine.clone();
        promise(async move {
            engine.initialize().await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Start pushing and pulling on a channel.
    pub fn start(&self, channel: u32) {
        self.engine.start(channel as usize);
    }

    /// Stop a channel; a later start resumes where it left off.
    pub fn stop(&self, channel: u32) {
        self.engine.stop(channel as usize);
    }

    /// The outbox of these collections changed: push the channels that sync them.
    #[wasm_bindgen(js_name = notifyOutboxChanged)]
    pub fn notify_outbox_changed(&self, collections: Vec<String>) {
        let names: Vec<&str> = collections.iter().map(String::as_str).collect();
        self.engine.notify_outbox_changed(&names);
    }

    /// Retry every started channel's parked writes now.
    #[wasm_bindgen(js_name = retryRejected)]
    pub fn retry_rejected(&self) {
        self.engine.retry_rejected();
    }

    /// The parked event ids.
    #[wasm_bindgen(js_name = parkedIds)]
    pub fn parked_ids(&self) -> Vec<String> {
        self.engine.parked_ids()
    }

    /// Remove a parked write from the outbox and push what its record held back.
    pub fn discard(&self, event_id: String) -> Promise {
        let engine = self.engine.clone();
        promise(async move {
            engine.discard(&event_id).await?;
            Ok(JsValue::UNDEFINED)
        })
    }
}

/// A stored outbox event as the TypeScript client reads it: `{ id, type, collection, data,
/// recordId, createdAt }`, where a delete's `data` is `{ id: key }`.
fn stored_to_value(stored: &StoredEvent) -> Value {
    let mut map = Map::new();
    map.insert("id", Value::String(stored.id.clone()));
    map.insert("type", Value::from(stored.op.type_name()));
    map.insert("collection", Value::String(stored.collection.clone()));
    let data = match &stored.op {
        Op::Delete(key) => {
            let mut data = Map::new();
            data.insert("id", key.clone());
            Value::Object(data)
        }
        Op::Create(data) | Op::Update(data) => data.clone(),
    };
    map.insert("data", data);
    map.insert("recordId", Value::String(stored.record_id.clone()));
    map.insert("createdAt", Value::Number(stored.created_at as f64));
    Value::Object(map)
}

fn stored_from_value(value: &Value) -> Result<StoredEvent, HostError> {
    let text = |field: &str| {
        value
            .get(field)
            .and_then(Value::as_str)
            .map(String::from)
            .ok_or_else(|| HostError(format!("ez_sync: an outbox event needs a string {field}")))
    };
    let data = value.get("data").cloned().unwrap_or_default();
    let op = match value.get("type").and_then(Value::as_str) {
        Some("create") => Op::Create(data),
        Some("update") => Op::Update(data),
        Some("delete") => Op::Delete(data.get("id").cloned().unwrap_or_default()),
        _ => return Err("ez_sync: an outbox event needs a type".into()),
    };
    Ok(StoredEvent {
        id: text("id")?,
        collection: text("collection")?,
        record_id: text("recordId")?,
        op,
        created_at: value
            .get("createdAt")
            .and_then(Value::as_f64)
            .unwrap_or_default() as i64,
    })
}

fn record_key_from(value: &Value) -> RecordKey {
    let text = |field: &str| value.get(field).and_then(Value::as_str).unwrap_or_default();
    RecordKey::new(text("collection"), text("recordId"))
}

/// A read's scope: `undefined` for everything, a collection name, or `{ collection, recordId }`.
enum OwnedScope {
    All,
    Collection(String),
    Record(RecordKey),
}

impl OwnedScope {
    fn parse(json: Option<String>) -> Result<OwnedScope, HostError> {
        Ok(match json.as_deref().map(parse).transpose()? {
            None | Some(Value::Null) => OwnedScope::All,
            Some(Value::String(collection)) => OwnedScope::Collection(collection),
            Some(record) => OwnedScope::Record(record_key_from(&record)),
        })
    }

    fn scope(&self) -> Scope<'_> {
        match self {
            OwnedScope::All => Scope::All,
            OwnedScope::Collection(collection) => Scope::Collection(collection),
            OwnedScope::Record(key) => Scope::Record(key),
        }
    }
}

/// One `future_to_promise` for every async method: each instance of it is large.
fn promise<F>(future: F) -> Promise
where
    F: Future<Output = Result<JsValue, HostError>> + 'static,
{
    type Boxed = Pin<Box<dyn Future<Output = Result<JsValue, HostError>>>>;
    promise_of(Box::pin(future) as Boxed)
}

fn promise_of(future: Pin<Box<dyn Future<Output = Result<JsValue, HostError>>>>) -> Promise {
    wasm_bindgen_futures::future_to_promise(async move { future.await.map_err(js_error) })
}

fn json_value(value: Value) -> JsValue {
    JsValue::from_str(&value.to_json())
}

/// The `ez_sync_*` tables, read and written through any `sql` with
/// `query(sql, paramsJson): Promise<rowsJson>`: the storage, or one of its transactions.
/// Structured arguments and results are JSON text.
#[wasm_bindgen]
pub struct Store(ezsync_core::store::Store);

#[wasm_bindgen]
impl Store {
    /// The store of a `"sqlite"` or `"postgres"` database.
    #[wasm_bindgen(constructor)]
    pub fn new(dialect: &str) -> Store {
        Store(ezsync_core::store::Store::new(match dialect {
            "postgres" => Dialect::Postgres,
            _ => Dialect::Sqlite,
        }))
    }

    /// Create the tables when missing, or recreate them when an older schema version left
    /// them.
    pub fn initialize(&self, sql: JsSql) -> Promise {
        let store = self.0;
        promise(async move {
            store.initialize(&sql).await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Append outbox events (a JSON array), recording each as applied.
    #[wasm_bindgen(js_name = appendEvents)]
    pub fn append_events(&self, sql: JsSql, events_json: String) -> Promise {
        let store = self.0;
        promise(async move {
            let events = match parse(&events_json)? {
                Value::Array(items) => items
                    .iter()
                    .map(stored_from_value)
                    .collect::<Result<Vec<_>, _>>()?,
                _ => return Err("ez_sync: events must be an array".into()),
            };
            store.append_events(&sql, &events).await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Whether an event with this id was appended, even if acknowledged since.
    #[wasm_bindgen(js_name = hasAppliedEvent)]
    pub fn has_applied_event(&self, sql: JsSql, event_id: String) -> Promise {
        let store = self.0;
        promise(async move {
            Ok(JsValue::from_bool(
                store.has_applied_event(&sql, &event_id).await?,
            ))
        })
    }

    /// Pending events in commit order, as JSON (see `appendEvents`).
    #[wasm_bindgen(js_name = pendingEvents)]
    pub fn pending_events(&self, sql: JsSql, scope_json: Option<String>) -> Promise {
        let store = self.0;
        promise(async move {
            let scope = OwnedScope::parse(scope_json)?;
            let events = store.pending_events(&sql, scope.scope()).await?;
            Ok(json_value(Value::Array(
                events.iter().map(stored_to_value).collect(),
            )))
        })
    }

    /// The id and collection of every pending event, as JSON.
    #[wasm_bindgen(js_name = pendingKeys)]
    pub fn pending_keys(&self, sql: JsSql) -> Promise {
        let store = self.0;
        promise(async move {
            let keys = store.pending_keys(&sql).await?;
            Ok(json_value(Value::Array(
                keys.into_iter()
                    .map(|key| {
                        let mut map = Map::new();
                        map.insert("id", Value::String(key.id));
                        map.insert("collection", Value::String(key.collection));
                        Value::Object(map)
                    })
                    .collect(),
            )))
        })
    }

    /// Remove events from the outbox.
    #[wasm_bindgen(js_name = deleteEvents)]
    pub fn delete_events(&self, sql: JsSql, ids: Vec<String>) -> Promise {
        let store = self.0;
        promise(async move {
            let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
            store.delete_events(&sql, &ids).await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// A collection's serialized checkpoint, or `undefined`.
    pub fn checkpoint(&self, sql: JsSql, collection: String) -> Promise {
        let store = self.0;
        promise(async move {
            let checkpoint = store.checkpoint(&sql, &collection).await?;
            Ok(checkpoint.map_or(JsValue::UNDEFINED, |text| JsValue::from_str(&text)))
        })
    }

    /// Replace a collection's checkpoint; `undefined` removes it.
    #[wasm_bindgen(js_name = saveCheckpoint)]
    pub fn save_checkpoint(
        &self,
        sql: JsSql,
        collection: String,
        checkpoint: Option<String>,
    ) -> Promise {
        let store = self.0;
        promise(async move {
            store
                .save_checkpoint(&sql, &collection, checkpoint.as_deref())
                .await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Skipped remote events as JSON `[{ collection, recordId, event }]`.
    #[wasm_bindgen(js_name = skippedEvents)]
    pub fn skipped_events(&self, sql: JsSql, scope_json: Option<String>) -> Promise {
        let store = self.0;
        promise(async move {
            let scope = OwnedScope::parse(scope_json)?;
            let skipped = store.skipped_events(&sql, scope.scope()).await?;
            Ok(json_value(Value::Array(
                skipped
                    .iter()
                    .map(|entry| {
                        let mut map = Map::new();
                        map.insert("collection", Value::String(entry.key.collection.clone()));
                        map.insert("recordId", Value::String(entry.key.record_id.clone()));
                        map.insert("event", entry.event.to_value());
                        Value::Object(map)
                    })
                    .collect(),
            )))
        })
    }

    /// Insert or replace a record's skipped remote event (`{ collection, recordId, event }`).
    #[wasm_bindgen(js_name = upsertSkippedEvent)]
    pub fn upsert_skipped_event(&self, sql: JsSql, entry_json: String) -> Promise {
        let store = self.0;
        promise(async move {
            let entry = parse(&entry_json)?;
            let event = entry
                .get("event")
                .and_then(Event::from_value)
                .ok_or_else(|| HostError::from("ez_sync: a skipped event is not readable"))?;
            store
                .upsert_skipped_event(&sql, &record_key_from(&entry), &event)
                .await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Remove the skipped events of records (`[{ collection, recordId }]`).
    #[wasm_bindgen(js_name = removeSkippedEvents)]
    pub fn remove_skipped_events(&self, sql: JsSql, keys_json: String) -> Promise {
        let store = self.0;
        promise(async move {
            let keys = match parse(&keys_json)? {
                Value::Array(items) => items.iter().map(record_key_from).collect(),
                _ => Vec::new(),
            };
            store.remove_skipped_events(&sql, &keys).await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// A record's last seen revision, or `undefined`.
    pub fn revision(&self, sql: JsSql, collection: String, record_id: String) -> Promise {
        let store = self.0;
        promise(async move {
            let rev = store
                .revision(&sql, &RecordKey::new(collection, record_id))
                .await?;
            Ok(rev.map_or(JsValue::UNDEFINED, |rev| JsValue::from_f64(rev as f64)))
        })
    }

    /// Insert or replace a record's revision.
    #[wasm_bindgen(js_name = upsertRevision)]
    pub fn upsert_revision(
        &self,
        sql: JsSql,
        collection: String,
        record_id: String,
        rev: f64,
    ) -> Promise {
        let store = self.0;
        promise(async move {
            store
                .upsert_revision(&sql, &RecordKey::new(collection, record_id), rev as u64)
                .await?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Forget a collection's revisions, except those of records with pending events.
    #[wasm_bindgen(js_name = removeRevisions)]
    pub fn remove_revisions(&self, sql: JsSql, collection: String) -> Promise {
        let store = self.0;
        promise(async move {
            store.remove_revisions(&sql, &collection).await?;
            Ok(JsValue::UNDEFINED)
        })
    }
}
