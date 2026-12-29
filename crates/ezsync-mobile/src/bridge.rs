//! The engine behind one channel of JSON messages, for the React Native package.
//!
//! JavaScript cannot be called and waited for the way Swift and Kotlin can. So everything is a
//! message: the app's side sends calls and gets replies and events, and what the engine asks of
//! the app (a token, a conflict, the app's own sync adapter) is a request that it answers later.
//! The native modules only carry the text. `packages/client-react-native/src/messages.ts` is the
//! other end of it.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::Value;
use tokio::sync::{mpsc, oneshot};
use tokio::task::{spawn_local, JoinSet, LocalSet};

use crate::adapter::{Checkpoint, PendingWrite, PullStream, PushBatch, PushFailure, ServerChange};
use crate::database::{DatabaseAdapter, DatabaseSteps, SqlStep, SqlValue};
use crate::engine::{open_engine, Engine};
use crate::types::{
    Change, ChangeKind, CollectionConfig, Conflict, ConflictResolver, EngineConfig, EngineEvent,
    EventListener, PullState, Resolution, Server, SyncError, TableConfig, TokenProvider, Write,
};

/// Gets every message for the app's side, in order: return at once.
#[uniffi::export(with_foreign)]
pub trait BridgeListener: Send + Sync {
    /// A message, as one line of JSON.
    fn on_message(&self, message: String);
}

/// Clients driven by messages. Shutting it down closes them all.
#[derive(uniffi::Object)]
pub struct Bridge {
    inbox: Mutex<Option<mpsc::UnboundedSender<String>>>,
    thread: Mutex<Option<JoinHandle<()>>>,
    outbox: Arc<Outbox>,
}

/// The threads of closed bridges, which may still be closing database files. An app that reloads
/// its JavaScript opens the same files again right away, and waits for these first.
static CLOSING: Mutex<Vec<JoinHandle<()>>> = Mutex::new(Vec::new());

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[uniffi::export]
impl Bridge {
    /// A bridge whose clients keep their database files in `folder`, which must exist.
    #[uniffi::constructor]
    pub fn new(
        folder: String,
        listener: Arc<dyn BridgeListener>,
    ) -> Result<Arc<Bridge>, SyncError> {
        let (inbox, messages) = mpsc::unbounded_channel();
        let outbox = Arc::new(Outbox {
            listener: Mutex::new(Some(listener)),
            requests: Mutex::default(),
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .map_err(SyncError::new)?;
        let host = Host {
            folder: folder.into(),
            outbox: outbox.clone(),
            clients: HashMap::new(),
            running: JoinSet::new(),
        };
        let thread = std::thread::Builder::new()
            .name("ezsync-bridge".into())
            .spawn(move || LocalSet::new().block_on(&runtime, host.serve(messages)))
            .map_err(SyncError::new)?;
        Ok(Arc::new(Bridge {
            inbox: Mutex::new(Some(inbox)),
            thread: Mutex::new(Some(thread)),
            outbox,
        }))
    }

    /// Take a message from the app's side. Messages are handled in order.
    pub fn send(&self, message: String) {
        if let Some(inbox) = lock(&self.inbox).as_ref() {
            let _ = inbox.send(message);
        }
    }

    /// Close every client, without waiting for it. No message comes after this returns.
    pub fn shutdown(&self) {
        // First, so that an engine waiting for an answer goes on and can stop.
        self.outbox.close();
        lock(&self.inbox).take();
        if let Some(thread) = lock(&self.thread).take() {
            lock(&CLOSING).push(thread);
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// A message from the app's side.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Incoming {
    /// Open a client under a name of the app's choice.
    Open {
        id: u64,
        client: String,
        #[serde(flatten)]
        config: OpenConfig,
    },
    /// Call a client.
    Call { id: u64, client: String, call: Call },
    /// Answer a request.
    Answer {
        request: u64,
        #[serde(default)]
        value: Value,
        error: Option<Failure>,
    },
    /// Deliver to a pull that is running.
    Deliver { request: u64, delivery: Delivery },
    /// The server has these writes of a push that is running.
    Accept {
        id: u64,
        request: u64,
        writes: Vec<String>,
    },
    /// Ask for the next statement of a transaction that is running, or `null` to commit.
    Step {
        id: u64,
        request: u64,
        /// What the last one gave. Missing before the first one.
        rows: Option<Vec<Vec<Value>>>,
        /// Why the last one failed.
        error: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenConfig {
    /// The file's name in the bridge's folder; in memory without one.
    database: Option<String>,
    /// Whether everything is kept in the app's own database instead.
    #[serde(default)]
    app_database: bool,
    /// SQL that creates and changes the tables.
    #[serde(default)]
    migrations: Vec<String>,
    collections: Vec<Collection>,
    servers: Vec<ServerConfig>,
    /// Whether the app decides conflicts.
    resolves: bool,
}

#[derive(Deserialize)]
struct Collection {
    name: String,
    key: Vec<String>,
    table: Option<Table>,
}

#[derive(Deserialize)]
struct Table {
    name: String,
    #[serde(default)]
    booleans: Vec<String>,
    #[serde(default)]
    json: Vec<String>,
}

impl From<Collection> for CollectionConfig {
    fn from(Collection { name, key, table }: Collection) -> CollectionConfig {
        let table = table.map(|table| TableConfig {
            name: table.name,
            booleans: table.booleans,
            json: table.json,
        });
        CollectionConfig { name, key, table }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ServerConfig {
    DurableObject {
        collections: Option<Vec<String>>,
        url: String,
    },
    #[serde(rename_all = "camelCase")]
    Custom {
        collections: Option<Vec<String>>,
        keeps_revisions: bool,
    },
}

#[derive(Deserialize)]
#[serde(tag = "method", rename_all = "camelCase")]
enum Call {
    Start,
    Pause,
    PushNow,
    RetryRejected,
    Write {
        writes: Vec<LocalWrite>,
    },
    Get {
        collection: String,
        key: Value,
    },
    All {
        collection: String,
    },
    Query {
        sql: String,
        arguments: Vec<Value>,
    },
    /// The same, with the values of each row by position.
    QueryRows {
        sql: String,
        arguments: Vec<Value>,
    },
    PendingCount,
    RejectedIds,
    Discard {
        #[serde(rename = "writeId")]
        write_id: String,
    },
    Close,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum LocalWrite {
    Insert { collection: String, row: Value },
    Update { collection: String, row: Value },
    Delete { collection: String, key: Value },
}

impl From<LocalWrite> for Write {
    fn from(write: LocalWrite) -> Write {
        match write {
            LocalWrite::Insert { collection, row } => Write::Insert {
                collection,
                row: row.to_string(),
            },
            LocalWrite::Update { collection, row } => Write::Update {
                collection,
                row: row.to_string(),
            },
            LocalWrite::Delete { collection, key } => Write::Delete {
                collection,
                key: key.to_string(),
            },
        }
    }
}

/// A change from the app's server, as the sync adapters of the TypeScript client write it.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum RemoteEvent {
    #[serde(alias = "create")]
    Update {
        collection: String,
        data: Value,
        rev: Option<u64>,
    },
    Delete {
        collection: String,
        id: Value,
        rev: Option<u64>,
    },
}

impl From<RemoteEvent> for ServerChange {
    fn from(event: RemoteEvent) -> ServerChange {
        match event {
            RemoteEvent::Update {
                collection,
                data,
                rev,
            } => ServerChange::Save {
                collection,
                row: data.to_string(),
                rev,
            },
            RemoteEvent::Delete {
                collection,
                id,
                rev,
            } => ServerChange::Delete {
                collection,
                key: id.to_string(),
                rev,
            },
        }
    }
}

fn server_changes(events: Vec<RemoteEvent>) -> Vec<ServerChange> {
    events.into_iter().map(Into::into).collect()
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Delivery {
    Commit {
        changes: Vec<RemoteEvent>,
        checkpoints: BTreeMap<String, String>,
        preview: bool,
    },
    CaughtUp {
        collections: Option<Vec<String>>,
    },
    #[serde(rename_all = "camelCase")]
    Previewed {
        collection: String,
        has_data: bool,
    },
    Count {
        collection: String,
        total: u64,
    },
}

impl Delivery {
    fn deliver(self, stream: &PullStream) {
        match self {
            Delivery::Commit {
                changes,
                checkpoints,
                preview,
            } => {
                let checkpoints = checkpoints
                    .into_iter()
                    .map(|(collection, value)| Checkpoint { collection, value })
                    .collect();
                if let Err(error) = stream.commit(server_changes(changes), checkpoints, preview) {
                    stream.fail(error.to_string());
                }
            }
            Delivery::CaughtUp { collections } => stream.caught_up(collections),
            Delivery::Previewed {
                collection,
                has_data,
            } => stream.previewed(collection, has_data),
            Delivery::Count { collection, total } => stream.count(collection, total),
        }
    }
}

/// Why the app could not do what the engine asked.
#[derive(Deserialize)]
struct Failure {
    message: String,
    /// Sending the same writes again would fail too.
    #[serde(default)]
    permanent: bool,
    /// Another device was first, and the server has these.
    events: Option<Vec<RemoteEvent>>,
}

impl Failure {
    fn new(message: &str) -> Failure {
        Failure {
            message: message.into(),
            permanent: false,
            events: None,
        }
    }
}

impl From<Failure> for SyncError {
    fn from(failure: Failure) -> SyncError {
        SyncError::new(failure.message)
    }
}

impl From<Failure> for PushFailure {
    fn from(failure: Failure) -> PushFailure {
        let reason = failure.message;
        match failure.events {
            Some(events) => PushFailure::Conflict {
                records: server_changes(events),
            },
            None if failure.permanent => PushFailure::Rejected { reason },
            None => PushFailure::Failed { reason },
        }
    }
}

type Answer = Result<Value, Failure>;

/// A message for the app's side.
#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Outgoing<'a> {
    Reply {
        id: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        value: Option<Box<RawValue>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Event {
        client: &'a str,
        event: Event,
    },
    Request {
        request: u64,
        client: &'a str,
        ask: Ask,
    },
    /// The engine does not wait for this answer any more.
    Cancel {
        request: u64,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Event {
    LocalChanges {
        changes: Vec<ChangeOut>,
    },
    RemoteChanges {
        changes: Vec<ChangeOut>,
    },
    Synced,
    Failed {
        reason: String,
    },
    WriteRejected {
        write_id: String,
        collection: String,
        reason: String,
    },
    OutboxChanged,
    PullProgress {
        collection: String,
        state: PullStateOut,
    },
    Missed,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Ask {
    Token {
        server: usize,
    },
    Resolve {
        remote: ChangeOut,
        local: Option<Box<RawValue>>,
    },
    Pull {
        server: usize,
        collections: Vec<String>,
        checkpoints: BTreeMap<String, String>,
    },
    Push {
        server: usize,
        client_id: String,
        events: Vec<WriteOut>,
    },
    /// Run a transaction in the app's own database: its statements come as answers to `Step`.
    Transaction,
}

/// A statement for the app's own database.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StepOut {
    sql: String,
    arguments: Vec<Value>,
    returns_rows: bool,
}

impl From<SqlStep> for StepOut {
    fn from(step: SqlStep) -> StepOut {
        let argument = |value| match value {
            SqlValue::Null => Value::Null,
            SqlValue::Integer { value } => value.into(),
            SqlValue::Real { value } => value.into(),
            SqlValue::Text { value } => value.into(),
        };
        StepOut {
            sql: step.sql,
            arguments: step.arguments.into_iter().map(argument).collect(),
            returns_rows: step.returns_rows,
        }
    }
}

/// A value that the app's own database gave.
fn sql_value(value: Value) -> Result<SqlValue, SyncError> {
    match value {
        Value::Null => Ok(SqlValue::Null),
        Value::Bool(value) => Ok(SqlValue::Integer {
            value: value.into(),
        }),
        Value::String(value) => Ok(SqlValue::Text { value }),
        Value::Number(number) => Ok(match number.as_i64() {
            Some(value) => SqlValue::Integer { value },
            None => SqlValue::Real {
                value: number.as_f64().unwrap_or_default(),
            },
        }),
        Value::Array(_) | Value::Object(_) => Err(SyncError::new(
            "ez_sync: a database adapter gives rows as arrays of strings, numbers and null",
        )),
    }
}

/// Takes what the last statement gave, and waits for the next one.
async fn next_step(
    steps: &DatabaseSteps,
    rows: Option<Vec<Vec<Value>>>,
    error: Option<String>,
) -> Result<Option<SqlStep>, SyncError> {
    if let Some(reason) = error {
        steps.fail(reason);
    } else if let Some(rows) = rows {
        let rows = rows
            .into_iter()
            .map(|row| row.into_iter().map(sql_value).collect())
            .collect::<Result<_, _>>();
        match rows {
            Ok(rows) => steps.answer(rows),
            Err(error) => steps.fail(error.to_string()),
        }
    }
    steps.next().await
}

fn kind_name(kind: ChangeKind) -> &'static str {
    match kind {
        ChangeKind::Create => "create",
        ChangeKind::Update => "update",
        ChangeKind::Delete => "delete",
    }
}

/// JSON that the engine wrote, put into a message without reading it again.
fn raw(json: String) -> Box<RawValue> {
    RawValue::from_string(json).expect("the engine writes JSON")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChangeOut {
    r#type: &'static str,
    collection: String,
    record_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Box<RawValue>>,
}

impl From<Change> for ChangeOut {
    fn from(change: Change) -> ChangeOut {
        ChangeOut {
            r#type: kind_name(change.kind),
            collection: change.collection,
            record_id: change.record_id,
            data: change.row.map(raw),
        }
    }
}

/// A write as the TypeScript client gives it to a sync adapter.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WriteOut {
    r#type: &'static str,
    collection: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Box<RawValue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<Box<RawValue>>,
    event_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    rev: Option<u64>,
}

impl From<PendingWrite> for WriteOut {
    fn from(write: PendingWrite) -> WriteOut {
        let is_delete = write.kind == ChangeKind::Delete;
        WriteOut {
            r#type: kind_name(write.kind),
            collection: write.collection,
            data: write.row.map(raw),
            id: is_delete.then(|| raw(write.key)),
            event_id: write.id,
            rev: write.rev,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PullStateOut {
    available: bool,
    has_remote_data: Option<bool>,
    caught_up: bool,
    pulled: u64,
    total: Option<u64>,
    last_pulled_at: Option<f64>,
}

impl From<PullState> for PullStateOut {
    fn from(state: PullState) -> PullStateOut {
        PullStateOut {
            available: state.available,
            has_remote_data: state.has_remote_data,
            caught_up: state.caught_up,
            pulled: state.pulled,
            total: state.total,
            last_pulled_at: state.last_pulled_at,
        }
    }
}

impl From<EngineEvent> for Event {
    fn from(event: EngineEvent) -> Event {
        let all = |changes: Vec<Change>| changes.into_iter().map(ChangeOut::from).collect();
        match event {
            EngineEvent::LocalChanges { changes } => Event::LocalChanges {
                changes: all(changes),
            },
            EngineEvent::RemoteChanges { changes } => Event::RemoteChanges {
                changes: all(changes),
            },
            EngineEvent::Synced => Event::Synced,
            EngineEvent::Failed { reason } => Event::Failed { reason },
            EngineEvent::WriteRejected {
                write_id,
                collection,
                reason,
            } => Event::WriteRejected {
                write_id,
                collection,
                reason,
            },
            EngineEvent::OutboxChanged => Event::OutboxChanged,
            EngineEvent::PullProgress { collection, state } => Event::PullProgress {
                collection,
                state: state.into(),
            },
            EngineEvent::Missed => Event::Missed,
        }
    }
}

/// A request that the app has not answered.
struct Pending {
    answer: Box<dyn FnOnce(Answer) + Send>,
    pull: Option<Arc<PullStream>>,
    push: Option<Arc<PushBatch>>,
    steps: Option<Arc<DatabaseSteps>>,
}

impl Pending {
    fn new(answer: impl FnOnce(Answer) + Send + 'static) -> Pending {
        Pending {
            answer: Box::new(answer),
            pull: None,
            push: None,
            steps: None,
        }
    }
}

#[derive(Default)]
struct Requests {
    closed: bool,
    last: u64,
    pending: HashMap<u64, Pending>,
}

/// Sends messages to the app's side, and keeps the requests it has to answer.
struct Outbox {
    listener: Mutex<Option<Arc<dyn BridgeListener>>>,
    requests: Mutex<Requests>,
}

impl Outbox {
    fn send(&self, message: &Outgoing<'_>) {
        // Locked during the call, so that nothing is sent once `close` returned.
        if let Some(listener) = lock(&self.listener).as_ref() {
            listener.on_message(serde_json::to_string(message).expect("messages are JSON"));
        }
    }

    fn reply(&self, id: u64, result: Result<Box<RawValue>, SyncError>) {
        let (value, error) = match result {
            Ok(value) => (Some(value), None),
            Err(error) => (None, Some(error.to_string())),
        };
        self.send(&Outgoing::Reply { id, value, error });
    }

    fn close(&self) {
        lock(&self.listener).take();
        let mut requests = lock(&self.requests);
        requests.closed = true;
        let pending = std::mem::take(&mut requests.pending);
        drop(requests);
        // Without their answers, the requests fail.
        drop(pending);
    }

    /// Ask the app. The request is cancelled if the result is dropped before the answer.
    fn ask(self: &Arc<Self>, client: &str, ask: Ask, pending: Pending) -> Asked {
        let mut requests = lock(&self.requests);
        requests.last += 1;
        let request = requests.last;
        if !requests.closed {
            requests.pending.insert(request, pending);
        }
        drop(requests);
        self.send(&Outgoing::Request {
            request,
            client,
            ask,
        });
        Asked {
            outbox: self.clone(),
            request,
        }
    }

    /// Ask the app, and wait without blocking the thread.
    async fn answer(
        self: &Arc<Self>,
        client: &str,
        ask: Ask,
        attach: impl FnOnce(&mut Pending),
    ) -> Answer {
        let (send, answer) = oneshot::channel();
        let mut pending = Pending::new(move |answer| drop(send.send(answer)));
        attach(&mut pending);
        let _asked = self.ask(client, ask, pending);
        answer.await.unwrap_or_else(|_| Err(Failure::new(CLOSED)))
    }
}

const CLOSED: &str = "ez_sync: the client is closed";

struct Asked {
    outbox: Arc<Outbox>,
    request: u64,
}

impl Drop for Asked {
    fn drop(&mut self) {
        let waiting = lock(&self.outbox.requests).pending.remove(&self.request);
        if waiting.is_some() {
            self.outbox.send(&Outgoing::Cancel {
                request: self.request,
            });
        }
    }
}

/// One client's callbacks, as messages.
#[derive(Clone)]
struct App {
    client: String,
    /// The place of the callback's server in the client's list.
    server: usize,
    outbox: Arc<Outbox>,
}

impl EventListener for App {
    fn on_event(&self, event: EngineEvent) {
        self.outbox.send(&Outgoing::Event {
            client: &self.client,
            event: event.into(),
        });
    }
}

impl ConflictResolver for App {
    fn resolve(&self, conflict: Conflict) -> Result<Resolution, SyncError> {
        // The engine's thread has to wait. It cannot use tokio's blocking calls, as it runs tasks.
        let (send, answer) = std::sync::mpsc::channel();
        let ask = Ask::Resolve {
            remote: conflict.remote.into(),
            local: conflict.local.map(raw),
        };
        let pending = Pending::new(move |answer| drop(send.send(answer)));
        let _asked = self.outbox.ask(&self.client, ask, pending);
        let answer = answer.recv().map_err(|_| SyncError::new(CLOSED))??;
        match (answer.as_str(), answer.get("data")) {
            (Some("local"), _) => Ok(Resolution::Local),
            (Some("remote"), _) => Ok(Resolution::Remote),
            (_, Some(row)) => Ok(Resolution::Merge {
                row: row.to_string(),
            }),
            _ => Err(SyncError::new(
                "ez_sync: a conflict is resolved with \"local\", \"remote\" or { data }",
            )),
        }
    }
}

#[async_trait::async_trait]
impl TokenProvider for App {
    async fn token(&self) -> Result<String, SyncError> {
        let ask = Ask::Token {
            server: self.server,
        };
        match self.outbox.answer(&self.client, ask, |_| ()).await? {
            Value::String(token) => Ok(token),
            _ => Err(SyncError::new("ez_sync: the token is not a string")),
        }
    }
}

#[async_trait::async_trait]
impl crate::adapter::SyncAdapter for App {
    async fn pull(&self, stream: Arc<PullStream>) -> Result<(), SyncError> {
        let ask = Ask::Pull {
            server: self.server,
            collections: stream.collections(),
            checkpoints: stream
                .checkpoints()
                .into_iter()
                .map(|checkpoint| (checkpoint.collection, checkpoint.value))
                .collect(),
        };
        self.outbox
            .answer(&self.client, ask, |pending| pending.pull = Some(stream))
            .await?;
        Ok(())
    }

    async fn push(&self, batch: Arc<PushBatch>) -> Result<(), PushFailure> {
        let ask = Ask::Push {
            server: self.server,
            client_id: batch.client_id(),
            events: batch.writes().into_iter().map(WriteOut::from).collect(),
        };
        self.outbox
            .answer(&self.client, ask, |pending| pending.push = Some(batch))
            .await?;
        Ok(())
    }
}

#[async_trait::async_trait]
impl DatabaseAdapter for App {
    async fn transaction(&self, steps: Arc<DatabaseSteps>) -> Result<(), SyncError> {
        self.outbox
            .answer(&self.client, Ask::Transaction, |pending| {
                pending.steps = Some(steps);
            })
            .await?;
        Ok(())
    }
}

/// The bridge's thread: its clients, and the calls to them.
struct Host {
    folder: PathBuf,
    outbox: Arc<Outbox>,
    /// The calls to each client.
    clients: HashMap<String, mpsc::UnboundedSender<(u64, Call)>>,
    running: JoinSet<()>,
}

/// Opens a client and runs the calls to it, until it is closed. Not in the bridge's loop: it needs
/// the messages that come after it to use the app's own database.
async fn run_client(
    id: u64,
    app: App,
    folder: PathBuf,
    config: OpenConfig,
    mut calls: mpsc::UnboundedReceiver<(u64, Call)>,
) {
    let outbox = app.outbox.clone();
    let (engine, reply) = match open(app, folder, config).await {
        Ok((engine, states)) => (Ok(engine), Ok(states)),
        Err(error) => (Err(error.clone()), Err(error)),
    };
    outbox.reply(id, reply);
    while let Some((id, call)) = calls.recv().await {
        let engine = engine.clone();
        let outbox = outbox.clone();
        // Tasks start in the order they are made, and so do the engine's calls.
        spawn_local(async move {
            let result = match engine {
                Ok(engine) => call.run(&engine).await,
                // There is nothing to close.
                Err(_) if matches!(call, Call::Close) => Ok(raw("null".into())),
                Err(error) => Err(error),
            };
            outbox.reply(id, result);
        });
    }
    if let Ok(engine) = engine {
        engine.shutdown().await;
    }
}

impl Host {
    async fn serve(mut self, mut messages: mpsc::UnboundedReceiver<String>) {
        while let Some(message) = messages.recv().await {
            self.receive(&message).await;
        }
        self.clients.clear();
        while self.running.join_next().await.is_some() {}
    }

    async fn receive(&mut self, message: &str) {
        let incoming = match serde_json::from_str(message) {
            Ok(incoming) => incoming,
            Err(error) => {
                // Only a caller can be told.
                let message: Value = serde_json::from_str(message).unwrap_or_default();
                if let Some(id) = message.get("id").and_then(Value::as_u64) {
                    self.outbox.reply(id, Err(SyncError::new(error)));
                }
                return;
            }
        };
        match incoming {
            Incoming::Open { id, client, config } => {
                let app = App {
                    client: client.clone(),
                    server: 0,
                    outbox: self.outbox.clone(),
                };
                let (calls, inbox) = mpsc::unbounded_channel();
                self.clients.insert(client, calls);
                while self.running.try_join_next().is_some() {}
                let folder = self.folder.clone();
                self.running
                    .spawn_local(run_client(id, app, folder, config, inbox));
            }
            Incoming::Call { id, client, call } => {
                let calls = match call {
                    Call::Close => self.clients.remove(&client),
                    _ => self.clients.get(&client).cloned(),
                };
                match calls {
                    Some(calls) => drop(calls.send((id, call))),
                    None if matches!(call, Call::Close) => {
                        self.outbox.reply(id, Ok(raw("null".into())));
                    }
                    None => self.outbox.reply(id, Err(SyncError::new(CLOSED))),
                }
            }
            Incoming::Answer {
                request,
                value,
                error,
            } => {
                let pending = lock(&self.outbox.requests).pending.remove(&request);
                if let Some(pending) = pending {
                    (pending.answer)(error.map_or(Ok(value), Err));
                }
            }
            Incoming::Deliver { request, delivery } => {
                let requests = lock(&self.outbox.requests);
                let pending = requests.pending.get(&request);
                let stream = pending.and_then(|pending| pending.pull.clone());
                drop(requests);
                if let Some(stream) = stream {
                    delivery.deliver(&stream);
                }
            }
            Incoming::Accept {
                id,
                request,
                writes,
            } => {
                let requests = lock(&self.outbox.requests);
                let pending = requests.pending.get(&request);
                let batch = pending.and_then(|pending| pending.push.clone());
                drop(requests);
                let outbox = self.outbox.clone();
                spawn_local(async move {
                    let result = match batch {
                        Some(batch) => batch.accept(writes).await,
                        None => Err(SyncError::new("ez_sync: the push has ended")),
                    };
                    outbox.reply(id, result.map(|()| raw("null".into())));
                });
            }
            Incoming::Step {
                id,
                request,
                rows,
                error,
            } => {
                let requests = lock(&self.outbox.requests);
                let pending = requests.pending.get(&request);
                let steps = pending.and_then(|pending| pending.steps.clone());
                drop(requests);
                let outbox = self.outbox.clone();
                spawn_local(async move {
                    let result = match steps {
                        Some(steps) => next_step(&steps, rows, error).await,
                        None => Err(SyncError::new("ez_sync: the transaction has ended")),
                    };
                    let step = |step: Option<SqlStep>| {
                        serde_json::value::to_raw_value(&step.map(StepOut::from))
                            .expect("a step is JSON")
                    };
                    outbox.reply(id, result.map(step));
                });
            }
        }
    }
}

/// Opens a client, and reads how far its collections were pulled before.
async fn open(
    app: App,
    folder: PathBuf,
    config: OpenConfig,
) -> Result<(Arc<Engine>, Box<RawValue>), SyncError> {
    let closing = std::mem::take(&mut *lock(&CLOSING));
    for thread in closing {
        let _ = thread.join();
    }
    let app = |server| {
        Arc::new(App {
            server,
            ..app.clone()
        })
    };
    let path = config.database.map(|name| folder.join(name));
    let names: Vec<String> = config
        .collections
        .iter()
        .map(|collection| collection.name.clone())
        .collect();
    let collections = config.collections.into_iter();
    let servers = config.servers.into_iter().enumerate();
    let engine = open_engine(
        EngineConfig {
            path: path.map(|path| path.to_string_lossy().into_owned()),
            collections: collections.map(Into::into).collect(),
            migrations: config.migrations,
        },
        app(0),
        config.resolves.then(|| app(0) as Arc<dyn ConflictResolver>),
        servers
            .map(|(place, server)| match server {
                ServerConfig::DurableObject { collections, url } => Server::DurableObject {
                    collections,
                    url,
                    tokens: app(place),
                },
                ServerConfig::Custom {
                    collections,
                    keeps_revisions,
                } => Server::Custom {
                    collections,
                    keeps_revisions,
                    adapter: app(place),
                },
            })
            .collect(),
        config
            .app_database
            .then(|| app(0) as Arc<dyn DatabaseAdapter>),
    )
    .await?;
    let mut states = BTreeMap::new();
    for name in names {
        if let Some(state) = engine.pull_state(name.clone()).await? {
            states.insert(name, PullStateOut::from(state));
        }
    }
    Ok((engine, serde_json::value::to_raw_value(&states)?))
}

impl Call {
    async fn run(self, engine: &Engine) -> Result<Box<RawValue>, SyncError> {
        let none = || raw("null".into());
        match self {
            Call::Start => engine.start(),
            Call::Pause => engine.pause(),
            Call::PushNow => engine.push_now(),
            Call::RetryRejected => engine.retry_rejected(),
            Call::Write { writes } => {
                engine
                    .write(writes.into_iter().map(Into::into).collect())
                    .await?
            }
            Call::Get { collection, key } => {
                let row = engine.get(collection, key.to_string()).await?;
                return Ok(row.map_or_else(none, raw));
            }
            Call::All { collection } => return Ok(raw(engine.all(collection).await?)),
            Call::Query { sql, arguments } => {
                let arguments = Value::Array(arguments).to_string();
                return Ok(raw(engine.query(sql, arguments).await?));
            }
            Call::QueryRows { sql, arguments } => {
                let arguments = Value::Array(arguments).to_string();
                return Ok(raw(engine.query_rows(sql, arguments).await?.rows));
            }
            Call::PendingCount => return Ok(raw(engine.pending_count().await?.to_string())),
            Call::RejectedIds => {
                return Ok(serde_json::value::to_raw_value(
                    &engine.rejected_ids().await?,
                )?)
            }
            Call::Discard { write_id } => engine.discard(write_id).await?,
            Call::Close => engine.shutdown().await,
        }
        Ok(none())
    }
}
