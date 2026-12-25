//! The sync engine: pushes the outbox through serialized, retried pushes (ADR-9) with refused
//! writes parked (ADR-10), and applies pulled batches in checkpointed transactions (ADR-11)
//! with conflicts reconciled (ADR-12, 13, 20). It runs on one thread; the host supplies the
//! database, the transports, timers and task spawning through the traits below.

use alloc::boxed::Box;
use alloc::collections::{BTreeSet, VecDeque};
use alloc::rc::{Rc, Weak};
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::cell::RefCell;
use core::future::Future;
use core::pin::Pin;

use crate::event::{Event, Op};
use crate::host::{Dialect, Executor, HostError, HostFuture};
use crate::key::{coerce_record_id, KeyConfig, PrimaryKey, RecordKey};
use crate::pull_state::PullEvent;
use crate::push::{split_point, Parked, ParkedWrites};
use crate::reconcile::{
    acknowledged_rev, applies_skipped, classify, Arrival, Decision, Numbering, Plan, Skipped,
};
use crate::store::{Scope, Store, StoredEvent};
use crate::value::Value;

/// A boxed future that cannot fail.
pub type LocalFuture<'a, T> = Pin<Box<dyn Future<Output = T> + 'a>>;

/// Changes applied per pull transaction. A larger batch commits in chunks, yielding between
/// them, so local writes are not held up for the whole batch.
pub const PULL_COMMIT_CHUNK_SIZE: usize = 200;

/// The checkpoint key the database's client id is stored under.
pub const CLIENT_ID_KEY: &str = "ez_sync:client_id";

const FIRST_BACKOFF_MS: u32 = 250;
const MAX_BACKOFF_MS: u32 = 8_000;

/// Timers, task spawning, the clock and ids.
pub trait Host {
    /// Run a task to completion in the background.
    fn spawn(&self, task: LocalFuture<'static, ()>);
    /// Resolve after `ms` milliseconds.
    fn sleep(&self, ms: u32) -> LocalFuture<'static, ()>;
    /// Milliseconds since the epoch.
    fn now(&self) -> f64;
    /// A new random id, such as a UUID.
    fn random_id(&self) -> String;
}

/// A database transaction: SQL for the `ez_sync_*` tables and the app's own tables.
pub trait Transaction {
    /// SQL in this transaction.
    fn sql(&self) -> &dyn Executor;
    /// Apply a change to the app's table: upsert the row by its primary key, or delete it.
    fn apply<'a>(&'a self, event: &'a Event) -> HostFuture<'a, ()>;
    /// The app's row of `collection` with primary key `key`.
    fn get<'a>(&'a self, collection: &'a str, key: &'a Value) -> HostFuture<'a, Option<Value>>;
}

/// The body of a transaction. A host may run it again when its storage retries the
/// transaction; each run starts from scratch.
pub type TxBody<'a> = Box<dyn FnMut(Rc<dyn Transaction>) -> HostFuture<'a, ()> + 'a>;

/// The app's database.
pub trait Database {
    /// SQL outside any transaction (after any open one ends).
    fn sql(&self) -> &dyn Executor;
    /// Run `body` in one transaction, committed when it succeeds.
    fn transaction<'a>(&'a self, body: TxBody<'a>) -> HostFuture<'a, ()>;
}

/// Why a push failed.
#[derive(Clone, Debug, PartialEq)]
pub enum PushError {
    /// A transient failure: pushed again after a backoff.
    Failed(HostError),
    /// A refusal that sending the same events again would meet as well: the refused events
    /// are narrowed down and parked.
    Rejected(HostError),
    /// Another device wrote these records first: the server's state of each, with `rev`.
    Conflict(Vec<Event>),
}

impl From<HostError> for PushError {
    fn from(error: HostError) -> PushError {
        PushError::Failed(error)
    }
}

/// What a push hands the transport.
pub struct PushRequest<'a> {
    /// The events, in outbox order, numbered on revisioned collections.
    pub events: &'a [Event],
    /// The database's random id, kept with the outbox.
    pub client_id: &'a str,
    /// Acknowledge the events the server durably accepted.
    pub ack: &'a Acknowledger,
}

/// A server connection: pushes and pull streams.
pub trait Transport {
    /// Push `request.events` and acknowledge what the server accepted, awaiting each
    /// acknowledgement, before resolving.
    fn push<'a>(&'a self, request: PushRequest<'a>) -> LocalFuture<'a, Result<(), PushError>>;
    /// Open a pull stream from these checkpoints (collection, serialized checkpoint) that
    /// delivers through `sink` until the subscription closes.
    fn pull<'a>(
        &'a self,
        checkpoints: Vec<(String, String)>,
        sink: PullSink,
    ) -> HostFuture<'a, Box<dyn Subscription>>;
}

/// An open pull stream.
pub trait Subscription {
    /// Stop delivering.
    fn close(self: Box<Self>);
}

/// Decides remote changes to records with pending local writes.
pub trait Resolver {
    /// The decision for `remote` over the local row (`None` when it has none).
    fn resolve<'a>(
        &'a self,
        remote: &'a Event,
        local: Option<&'a Value>,
    ) -> HostFuture<'a, Decision>;
}

/// What the engine reports.
pub trait Observer {
    /// A push or pull failed; it is retried.
    fn sync_error(&self, error: &HostError);
    /// A push or a pulled batch went through.
    fn sync_success(&self);
    /// A write was parked after a permanent refusal; reported once until it leaves the outbox.
    fn push_rejected(&self, event: &Event, error: &HostError);
    /// Events left the outbox or were parked.
    fn outbox_changed(&self);
    /// A collection's pull progressed.
    fn pull_state(&self, collection: &str, event: &PullEvent);
    /// Remote changes were applied to the app's tables.
    fn remote_committed(&self, events: &[Event]);
    /// Whether this context may still write; `false` once it lost leadership.
    fn can_commit(&self) -> bool {
        true
    }
}

/// One server connection and the collections it syncs.
pub struct ChannelConfig {
    /// The push queue's name: `global`, or the collection of a collection-level adapter.
    pub name: String,
    /// The collections it pushes and pulls.
    pub collections: Vec<String>,
    /// Of those, the ones whose records carry revisions.
    pub revisioned: Vec<String>,
    /// The connection.
    pub transport: Rc<dyn Transport>,
}

/// Everything the engine runs on.
pub struct EngineConfig {
    /// Timers and tasks.
    pub host: Rc<dyn Host>,
    /// The app's database.
    pub db: Rc<dyn Database>,
    /// Its dialect.
    pub dialect: Dialect,
    /// Where reports go.
    pub observer: Rc<dyn Observer>,
    /// The conflict policy; without one, local writes win.
    pub resolver: Option<Rc<dyn Resolver>>,
    /// The primary key of each collection; others are keyed by `id`.
    pub keys: Vec<KeyConfig>,
    /// The server connections.
    pub channels: Vec<ChannelConfig>,
}

enum PullTask {
    Batch {
        stream: u64,
        changes: Vec<Event>,
        checkpoints: Vec<(String, String)>,
        preview: bool,
    },
    Signal {
        stream: u64,
        collections: Vec<String>,
        signal: Signal,
    },
}

#[derive(Clone, Copy)]
enum Signal {
    CaughtUp,
    Previewed(bool),
    Count(u64),
}

#[derive(Default)]
struct ChannelState {
    session: Option<u64>,
    push_running: bool,
    push_again: bool,
    retry_timer: Option<u64>,
    stream: Option<u64>,
    connecting: bool,
    reconnect_timer: Option<u64>,
    reconnect_delay: u32,
    subscription: Option<Box<dyn Subscription>>,
    queue: VecDeque<PullTask>,
    draining: bool,
}

struct State {
    sessions: u64,
    streams: u64,
    parked: ParkedWrites,
    channels: Vec<ChannelState>,
    client_id: Option<String>,
}

struct Inner {
    config: EngineConfig,
    store: Store,
    state: RefCell<State>,
}

/// The sync engine. Clones share it.
#[derive(Clone)]
pub struct Engine(Rc<Inner>);

/// Acknowledges pushed events for a transport (see [`PushRequest::ack`]). Clones share it, so
/// a host can hand one to code that outlives the request.
#[derive(Clone)]
pub struct Acknowledger {
    inner: Rc<Inner>,
    failed: Rc<RefCell<Option<HostError>>>,
}

impl Acknowledger {
    /// Remove events the server durably accepted from the outbox. A failure fails the push,
    /// which is retried.
    // Boxed here so the future is compiled once, in this crate.
    pub fn acknowledge<'a>(&'a self, events: &'a [Event]) -> HostFuture<'a, ()> {
        Box::pin(async move {
            match self.inner.remove_from_outbox(events).await {
                Ok(_) => Ok(()),
                Err(error) => {
                    self.failed.replace(Some(error.clone()));
                    Err(error)
                }
            }
        })
    }
}

/// Where a pull stream delivers. Calls after the stream failed or sync stopped are dropped.
#[derive(Clone)]
pub struct PullSink {
    inner: Weak<Inner>,
    channel: usize,
    stream: u64,
}

impl PullSink {
    fn with(&self, run: impl FnOnce(&Rc<Inner>)) {
        if let Some(inner) = self.inner.upgrade() {
            run(&inner);
        }
    }

    /// Whether deliveries are still applied.
    pub fn is_active(&self) -> bool {
        self.inner
            .upgrade()
            .is_some_and(|inner| inner.is_active(self.channel, self.stream))
    }

    /// A batch of changes and the checkpoints to save with them. A `preview` batch is applied
    /// but not counted as pull progress.
    pub fn commit(&self, changes: Vec<Event>, checkpoints: Vec<(String, String)>, preview: bool) {
        let stream = self.stream;
        self.with(|inner| {
            inner.enqueue(
                self.channel,
                PullTask::Batch {
                    stream,
                    changes,
                    checkpoints,
                    preview,
                },
            )
        });
    }

    /// The stream failed: it is closed and opened again from the saved checkpoints.
    pub fn error(&self, error: HostError) {
        self.with(|inner| inner.stream_error(self.channel, self.stream, &error));
    }

    /// The backend's current state of `collections` (default: the stream's) was delivered.
    pub fn caught_up(&self, collections: Option<Vec<String>>) {
        self.signal(collections, Signal::CaughtUp);
    }

    /// A preview of `collection` was delivered.
    pub fn previewed(&self, collection: &str, has_data: bool) {
        self.signal(
            Some(alloc::vec![collection.into()]),
            Signal::Previewed(has_data),
        );
    }

    /// How many changes the stream's full pull of `collection` delivers.
    pub fn count(&self, collection: &str, total: u64) {
        self.signal(Some(alloc::vec![collection.into()]), Signal::Count(total));
    }

    fn signal(&self, collections: Option<Vec<String>>, signal: Signal) {
        let stream = self.stream;
        self.with(|inner| {
            let collections = collections
                .unwrap_or_else(|| inner.config.channels[self.channel].collections.clone());
            inner.enqueue(
                self.channel,
                PullTask::Signal {
                    stream,
                    collections,
                    signal,
                },
            );
        });
    }
}

impl Engine {
    /// An engine, stopped.
    pub fn new(config: EngineConfig) -> Engine {
        let channels = config
            .channels
            .iter()
            .map(|_| ChannelState::default())
            .collect();
        Engine(Rc::new(Inner {
            store: Store::new(config.dialect),
            state: RefCell::new(State {
                sessions: 0,
                streams: 0,
                parked: ParkedWrites::new(),
                channels,
                client_id: None,
            }),
            config,
        }))
    }

    /// The store, for writes the host makes in its own transactions (local writes).
    pub fn store(&self) -> Store {
        self.0.store.clone()
    }

    /// Create the `ez_sync_*` tables when missing.
    pub fn initialize(&self) -> HostFuture<'_, ()> {
        let store = &self.0.store;
        self.0.config.db.transaction(Box::new(move |tx| {
            Box::pin(async move { store.initialize(tx.sql()).await })
        }))
    }

    /// The index of the channel that syncs `collection`.
    pub fn channel_of(&self, collection: &str) -> Option<usize> {
        self.0.channel_of(collection)
    }

    /// Start a channel: push the outbox (parked writes first) and open its pull stream.
    pub fn start(&self, channel: usize) {
        self.0.start(channel);
    }

    /// Stop a channel: no more pushes, retries or pulls until started again.
    pub fn stop(&self, channel: usize) {
        self.0.stop(channel);
    }

    /// Push the outbox of these collections' channels, after writes made outside the engine.
    pub fn notify_outbox_changed(&self, collections: &[&str]) {
        for (index, channel) in self.0.config.channels.iter().enumerate() {
            if channel
                .collections
                .iter()
                .any(|name| collections.contains(&name.as_str()))
            {
                self.0.schedule_push(index);
            }
        }
    }

    /// Retry every started channel's parked writes now.
    pub fn retry_rejected(&self) {
        for channel in 0..self.0.config.channels.len() {
            if self.0.session(channel).is_some() {
                self.0.retry_now(channel);
            }
        }
    }

    /// The parked event ids.
    pub fn parked_ids(&self) -> Vec<String> {
        self.0.state.borrow().parked.ids().map(Into::into).collect()
    }

    /// Remove a parked write from the outbox, as if acknowledged, and push what its record held
    /// back. Does nothing when it is no longer parked. Fails, keeping it, when this context may
    /// no longer write.
    pub fn discard<'a>(&'a self, event_id: &'a str) -> HostFuture<'a, ()> {
        Box::pin(async move {
            let Some(parked) = self.0.state.borrow().parked.get(event_id).cloned() else {
                return Ok(());
            };
            if !self
                .0
                .remove_from_outbox(core::slice::from_ref(&parked.event))
                .await?
            {
                return Err(
                    "This context no longer leads the database: the event stays in the outbox."
                        .into(),
                );
            }
            let channels = self.0.config.channels.iter().enumerate();
            for (channel, _) in channels.filter(|(_, channel)| channel.name == parked.queue) {
                self.0.schedule_push(channel);
            }
            Ok(())
        })
    }
}

impl Inner {
    fn host(&self) -> &dyn Host {
        &*self.config.host
    }

    fn observer(&self) -> &dyn Observer {
        &*self.config.observer
    }

    fn may_commit(&self) -> bool {
        self.observer().can_commit()
    }

    fn channel_of(&self, collection: &str) -> Option<usize> {
        self.config
            .channels
            .iter()
            .position(|channel| channel.collections.iter().any(|name| name == collection))
    }

    fn session(&self, channel: usize) -> Option<u64> {
        self.state.borrow().channels[channel].session
    }

    fn queue(&self, channel: usize) -> &str {
        &self.config.channels[channel].name
    }

    fn key_config(&self, collection: &str) -> KeyConfig {
        self.config
            .keys
            .iter()
            .find(|config| config.collection == collection)
            .cloned()
            .unwrap_or_else(|| KeyConfig::new(collection, PrimaryKey::default()))
    }

    /// The primary key of the record an event changes.
    fn event_key(&self, event: &Event) -> Result<Value, HostError> {
        match &event.op {
            Op::Delete(id) => Ok(id.clone()),
            Op::Create(data) | Op::Update(data) => {
                let row = data
                    .as_object()
                    .ok_or_else(|| HostError::from("ez_sync: a change's data must be an object"))?;
                let key = self
                    .key_config(&event.collection)
                    .key_of(row)
                    .map_err(|e| HostError(e.to_string()))?;
                Ok(key.unwrap_or_default())
            }
        }
    }

    fn record_of(&self, event: &Event) -> Result<RecordKey, HostError> {
        let key = self.event_key(event)?;
        self.key_config(&event.collection)
            .record_key(Some(&key))
            .map_err(|e| HostError(e.to_string()))
    }

    fn report(&self, collections: &[String], event: &PullEvent) {
        for name in collections {
            self.observer().pull_state(name, event);
        }
    }

    // ---- lifecycle ----

    fn start(self: &Rc<Inner>, channel: usize) {
        {
            let mut state = self.state.borrow_mut();
            if state.channels[channel].session.is_some() {
                return;
            }
            state.sessions += 1;
            let session = state.sessions;
            let ch = &mut state.channels[channel];
            ch.session = Some(session);
            ch.reconnect_delay = FIRST_BACKOFF_MS;
        }
        // Starting sync retries parked writes at once.
        self.retry_now(channel);
        let inner = self.clone();
        self.host()
            .spawn(Box::pin(async move { inner.connect(channel).await }));
    }

    fn stop(&self, channel: usize) {
        let subscription = {
            let mut state = self.state.borrow_mut();
            let ch = &mut state.channels[channel];
            if ch.session.take().is_none() {
                return;
            }
            ch.stream = None;
            ch.subscription.take()
        };
        self.report(
            &self.config.channels[channel].collections,
            &PullEvent::Stopped,
        );
        if let Some(subscription) = subscription {
            subscription.close();
        }
    }

    fn retry_now(self: &Rc<Inner>, channel: usize) {
        self.state
            .borrow_mut()
            .parked
            .retry_on_next_push(self.queue(channel));
        self.schedule_push(channel);
    }

    // ---- push ----

    fn schedule_push(self: &Rc<Inner>, channel: usize) {
        {
            let mut state = self.state.borrow_mut();
            let ch = &mut state.channels[channel];
            if ch.session.is_none() {
                return;
            }
            ch.push_again = true;
            if ch.push_running {
                return;
            }
            ch.push_running = true;
        }
        let inner = self.clone();
        self.host()
            .spawn(Box::pin(async move { inner.run_push(channel).await }));
    }

    /// The channel's push loop: one push at a time, again while more were requested, each
    /// retried with a backoff until it goes through or the channel stops.
    async fn run_push(self: Rc<Inner>, channel: usize) {
        loop {
            let session = {
                let mut state = self.state.borrow_mut();
                let ch = &mut state.channels[channel];
                if !ch.push_again || ch.session.is_none() {
                    ch.push_running = false;
                    return;
                }
                ch.push_again = false;
                ch.session
            };
            let mut delay = FIRST_BACKOFF_MS;
            loop {
                match self.push_pending(channel).await {
                    Ok(free) => {
                        if free {
                            self.observer().sync_success();
                        }
                        break;
                    }
                    Err(error) => {
                        if self.session(channel) != session {
                            break;
                        }
                        self.observer().sync_error(&error);
                        self.host().sleep(delay).await;
                        if self.session(channel) != session {
                            // Stopped: a restart requests its own push.
                            break;
                        }
                        delay = (delay * 2).min(MAX_BACKOFF_MS);
                    }
                }
            }
        }
    }

    /// The channel's pending events, in outbox order, with their records.
    async fn pending(&self, channel: usize) -> Result<Vec<(Event, RecordKey)>, HostError> {
        let collections = &self.config.channels[channel].collections;
        let stored = self
            .store
            .pending_events(self.config.db.sql(), Scope::All)
            .await?;
        Ok(stored
            .into_iter()
            .filter(|event| collections.contains(&event.collection))
            .map(|event| (event.to_push_event(), event.record_key()))
            .collect())
    }

    /// The events still pending, in their order.
    async fn pending_among(
        &self,
        events: &[(Event, RecordKey)],
    ) -> Result<Vec<(Event, RecordKey)>, HostError> {
        let pending = self.store.pending_keys(self.config.db.sql()).await?;
        Ok(events
            .iter()
            .filter(|(event, _)| {
                pending
                    .iter()
                    .any(|key| Some(&key.id) == event.event_id.as_ref())
            })
            .cloned()
            .collect())
    }

    fn event_id(event: &Event) -> &str {
        event.event_id.as_deref().unwrap_or_default()
    }

    fn is_parked(&self, event: &Event) -> bool {
        self.state.borrow().parked.has(Self::event_id(event))
    }

    fn is_held(&self, event: &Event, record: &RecordKey) -> bool {
        self.state
            .borrow()
            .parked
            .is_held(&record.to_key_string(), Self::event_id(event))
    }

    /// Push the channel's outbox. Parked events, and later events of their records, are left
    /// out unless their retry is due: then they go first, starting with a probe. Resolves
    /// whether nothing stays parked.
    async fn push_pending(self: &Rc<Inner>, channel: usize) -> Result<bool, HostError> {
        let queue = self.queue(channel);
        let events = self.pending(channel).await?;
        let ids: Vec<&str> = events
            .iter()
            .map(|(event, _)| Self::event_id(event))
            .collect();
        // A parked event can leave the outbox without this engine, e.g. by a conflict decision.
        if self.state.borrow_mut().parked.forget_absent(queue, &ids) {
            self.observer().outbox_changed();
        }
        let mut rejections = Vec::new();
        let mut to_push = events.clone();
        if self.state.borrow().parked.is_retry_due(queue) {
            let parked: Vec<_> = events
                .iter()
                .filter(|(event, _)| self.is_parked(event))
                .cloned()
                .collect();
            if !parked.is_empty() && self.retry_parked(channel, parked, &mut rejections).await? {
                to_push = self.pending_among(&events).await?;
            }
            self.state.borrow_mut().parked.clear_retry_due(queue);
        }
        to_push.retain(|(event, record)| !self.is_parked(event) && !self.is_held(event, record));
        if !to_push.is_empty() {
            self.push_and_acknowledge(channel, to_push, &mut rejections)
                .await?;
        }
        if let Some(last) = rejections.last() {
            self.observer().sync_error(last);
        }
        let parked = self.state.borrow().parked.has_queue(queue);
        if parked {
            self.schedule_retry(channel);
        } else {
            self.state.borrow_mut().parked.reset_retries(queue);
        }
        Ok(!parked)
    }

    /// Retry the parked events with one probe pushed alone; only once it is accepted are the
    /// others pushed. Resolves whether it was.
    async fn retry_parked(
        self: &Rc<Inner>,
        channel: usize,
        parked: Vec<(Event, RecordKey)>,
        rejections: &mut Vec<HostError>,
    ) -> Result<bool, HostError> {
        let queue = self.queue(channel);
        let ids: Vec<&str> = parked
            .iter()
            .map(|(event, _)| Self::event_id(event))
            .collect();
        let probe_id = String::from(
            self.state
                .borrow()
                .parked
                .probe(queue, &ids)
                .unwrap_or_default(),
        );
        let (probe, others): (Vec<_>, Vec<_>) = parked
            .into_iter()
            .partition(|(event, _)| Self::event_id(event) == probe_id);
        self.push_and_acknowledge(channel, probe, rejections)
            .await?;
        self.state.borrow_mut().parked.set_probe(queue, &probe_id);
        // An acknowledged event is no longer parked.
        if self.state.borrow().parked.has(&probe_id) {
            return Ok(false);
        }
        if !others.is_empty() {
            self.push_and_acknowledge(channel, others, rejections)
                .await?;
        }
        Ok(true)
    }

    /// Push `events` and acknowledge what was accepted. A permanent refusal pushes them again
    /// in halves, in order, until each refused event was pushed alone, and parks those.
    /// Resolves `false` after a conflict: the rest waits for the push the decision requested.
    fn push_and_acknowledge<'a>(
        self: &'a Rc<Inner>,
        channel: usize,
        events: Vec<(Event, RecordKey)>,
        rejections: &'a mut Vec<HostError>,
    ) -> LocalFuture<'a, Result<bool, HostError>> {
        Box::pin(async move {
            let events = match self.push_once(channel, &events).await {
                Ok(()) => return Ok(true),
                Err(PushError::Conflict(server)) => {
                    self.resolve_push_conflict(channel, server).await?;
                    return Ok(false);
                }
                Err(PushError::Failed(error)) => return Err(error),
                Err(PushError::Rejected(error)) => match <[_; 1]>::try_from(events) {
                    Ok([(event, record)]) => {
                        self.park(channel, event, record, error, rejections);
                        return Ok(true);
                    }
                    Err(events) => events,
                },
            };
            // A provider stops at the refused write; what it acknowledged has left the outbox.
            let remaining = self.pending_among(&events).await?;
            let middle = split_point(remaining.len());
            for half in [&remaining[..middle], &remaining[middle..]] {
                // A pulled conflict's decision may have replaced events since they were read.
                let mut part = self.pending_among(half).await?;
                part.retain(|(event, record)| !self.is_held(event, record));
                if !part.is_empty() && !self.push_and_acknowledge(channel, part, rejections).await?
                {
                    return Ok(false);
                }
            }
            Ok(true)
        })
    }

    /// One transport push of `events`, numbered from their records' stored revisions.
    async fn push_once(
        self: &Rc<Inner>,
        channel: usize,
        events: &[(Event, RecordKey)],
    ) -> Result<(), PushError> {
        let config = &self.config.channels[channel];
        let mut numbering = Numbering::new();
        let mut numbered = Vec::with_capacity(events.len());
        for (event, record) in events {
            let mut event = event.clone();
            if config.revisioned.contains(&event.collection) {
                let key = record.to_key_string();
                let stored = match numbering.knows(&key) {
                    true => None,
                    false => self.store.revision(self.config.db.sql(), record).await?,
                };
                event.rev = Some(numbering.next(&key, stored));
            }
            numbered.push(event);
        }
        let client_id = self.client_id().await?;
        let ack = Acknowledger {
            inner: self.clone(),
            failed: Rc::default(),
        };
        config
            .transport
            .push(PushRequest {
                events: &numbered,
                client_id: &client_id,
                ack: &ack,
            })
            .await?;
        match ack.failed.take() {
            Some(error) => Err(PushError::Failed(error)),
            None => Ok(()),
        }
    }

    /// The database's client id, created when missing.
    async fn client_id(&self) -> Result<String, HostError> {
        if let Some(id) = self.state.borrow().client_id.clone() {
            return Ok(id);
        }
        let sql = self.config.db.sql();
        let id = match self.store.checkpoint(sql, CLIENT_ID_KEY).await? {
            Some(id) => id,
            None => {
                let id = self.host().random_id();
                self.store
                    .save_checkpoint(sql, CLIENT_ID_KEY, Some(&id))
                    .await?;
                id
            }
        };
        self.state.borrow_mut().client_id = Some(id.clone());
        Ok(id)
    }

    /// Park an event refused on its own, and report it the first time.
    fn park(
        &self,
        channel: usize,
        event: Event,
        record: RecordKey,
        error: HostError,
        rejections: &mut Vec<HostError>,
    ) {
        if !self.may_commit() {
            return;
        }
        let parked = Parked {
            event_id: Self::event_id(&event).into(),
            queue: self.queue(channel).into(),
            record: record.to_key_string(),
            event: event.clone(),
        };
        let first = self.state.borrow_mut().parked.park(parked);
        if first {
            self.observer().outbox_changed();
            self.observer().push_rejected(&event, &error);
        }
        rejections.push(error);
    }

    fn schedule_retry(self: &Rc<Inner>, channel: usize) {
        let delay = {
            let mut state = self.state.borrow_mut();
            let session = state.channels[channel].session;
            let ch = &mut state.channels[channel];
            if session.is_none() || ch.retry_timer == session {
                return;
            }
            ch.retry_timer = session;
            state
                .parked
                .next_retry_delay(&self.config.channels[channel].name)
        };
        let session = self.session(channel);
        let inner = self.clone();
        let sleep = self.host().sleep(delay);
        self.host().spawn(Box::pin(async move {
            sleep.await;
            {
                let mut state = inner.state.borrow_mut();
                let ch = &mut state.channels[channel];
                if ch.retry_timer != session || ch.session != session {
                    return;
                }
                ch.retry_timer = None;
            }
            inner.retry_now(channel);
        }));
    }

    /// Decide a refused push's server state like pulled conflicts, in one transaction, and push
    /// again. Events of these records parked earlier go with it.
    async fn resolve_push_conflict(
        self: &Rc<Inner>,
        channel: usize,
        server: Vec<Event>,
    ) -> Result<(), HostError> {
        if !self.may_commit() {
            return Ok(());
        }
        let applied = RefCell::new(Vec::new());
        let records = RefCell::new(Vec::new());
        let (this, server_ref, applied_ref, records_ref) = (&**self, &server, &applied, &records);
        self.config
            .db
            .transaction(Box::new(move |tx| {
                Box::pin(async move {
                    applied_ref.borrow_mut().clear();
                    records_ref.borrow_mut().clear();
                    let pending = RefCell::new(this.store.pending_records(tx.sql()).await?);
                    for event in server_ref {
                        let (resolved, _, record) = this
                            .reconcile(&tx, event.clone(), None, &pending, true)
                            .await?;
                        records_ref.borrow_mut().push(record.to_key_string());
                        if let Some(resolved) = resolved {
                            tx.apply(&resolved).await?;
                            applied_ref.borrow_mut().push(resolved);
                        }
                    }
                    Ok(())
                })
            }))
            .await?;
        let records = records.into_inner();
        let records: Vec<&str> = records.iter().map(String::as_str).collect();
        self.state.borrow_mut().parked.forget_records(&records);
        self.observer().outbox_changed();
        self.announce(applied.into_inner());
        self.schedule_push(channel);
        Ok(())
    }

    fn announce(&self, applied: Vec<Event>) {
        if !applied.is_empty() {
            self.observer().remote_committed(&applied);
        }
    }

    /// Remove pushed events from the outbox in one transaction. A record left with no pending
    /// writes takes its skipped remote event there, unless that is a stale echo. An
    /// acknowledged `rev` raises the stored revision. Resolves `false` when this context may no
    /// longer write.
    async fn remove_from_outbox(&self, events: &[Event]) -> Result<bool, HostError> {
        if !self.may_commit() {
            return Ok(false);
        }
        let ids: Vec<&str> = events
            .iter()
            .filter_map(|event| event.event_id.as_deref())
            .collect();
        let mut records: Vec<(RecordKey, Option<u64>)> = Vec::new();
        for event in events {
            let record = self.record_of(event)?;
            match records.iter_mut().find(|(key, _)| *key == record) {
                Some(entry) => entry.1 = event.rev.or(entry.1),
                None => records.push((record, event.rev)),
            }
        }
        let applied = RefCell::new(Vec::new());
        let (store, ids_ref, records_ref, applied_ref) = (&self.store, &ids, &records, &applied);
        self.config
            .db
            .transaction(Box::new(move |tx| {
                Box::pin(async move {
                    applied_ref.borrow_mut().clear();
                    let sql = tx.sql();
                    store.delete_events(sql, ids_ref).await?;
                    let mut skipped = None;
                    let mut settled = Vec::new();
                    for (record, acknowledged) in records_ref {
                        let stored = store.revision(sql, record).await?.unwrap_or(0);
                        if let Some(rev) = acknowledged_rev(*acknowledged, stored) {
                            store.upsert_revision(sql, record, rev).await?;
                        }
                        if !store
                            .pending_events(sql, Scope::Record(record))
                            .await?
                            .is_empty()
                        {
                            continue;
                        }
                        if skipped.is_none() {
                            skipped = Some(store.skipped_events(sql, Scope::All).await?);
                        }
                        let found = skipped.iter().flatten().find(|entry| entry.key == *record);
                        let Some(entry) = found else { continue };
                        settled.push(record.clone());
                        let rev = entry.event.rev;
                        let stored = match rev {
                            Some(_) => store.revision(sql, record).await?.unwrap_or(0),
                            None => 0,
                        };
                        if !applies_skipped(rev, stored) {
                            continue;
                        }
                        tx.apply(&entry.event).await?;
                        applied_ref.borrow_mut().push(entry.event.clone());
                        if let Some(rev) = rev {
                            store.upsert_revision(sql, record, rev).await?;
                        }
                    }
                    // Removed with the acknowledgement: a failed transaction keeps them.
                    if !settled.is_empty() {
                        store.remove_skipped_events(sql, &settled).await?;
                    }
                    Ok(())
                })
            }))
            .await?;
        {
            let mut state = self.state.borrow_mut();
            for id in &ids {
                state.parked.forget(id);
            }
        }
        self.observer().outbox_changed();
        self.announce(applied.into_inner());
        Ok(true)
    }

    // ---- reconcile ----

    /// Reconcile a pulled (or push-refused) event with the record's pending writes, in `tx`.
    /// Resolves the event to apply, if any, whether the outbox gained a write to push, and the
    /// record.
    /// `skipped` holds the record key strings with a stored skipped event, kept up to date.
    async fn reconcile(
        &self,
        tx: &Rc<dyn Transaction>,
        remote: Event,
        skipped: Option<&RefCell<BTreeSet<String>>>,
        pending_records: &RefCell<BTreeSet<String>>,
        push_conflict: bool,
    ) -> Result<(Option<Event>, bool, RecordKey), HostError> {
        let sql = tx.sql();
        let key = self.event_key(&remote)?;
        let config = self.key_config(&remote.collection);
        let record = config
            .record_key(Some(&key))
            .map_err(|e| HostError(e.to_string()))?;
        let stored = match remote.rev {
            Some(_) => self.store.revision(sql, &record).await?.unwrap_or(0),
            None => 0,
        };
        let record_string = record.to_key_string();
        // Records known to have no pending events skip the lookup.
        let pending = if pending_records.borrow().contains(&record_string) {
            self.store
                .pending_events(sql, Scope::Record(&record))
                .await?
        } else {
            Vec::new()
        };
        let ops: Vec<Op> = pending.iter().map(|event| event.op.clone()).collect();
        let plan = match classify(remote.rev, stored, pending.len(), push_conflict) {
            Arrival::Stale => Plan::drop(),
            Arrival::Apply => Plan::apply(remote.clone()),
            Arrival::Echo => Plan::remember(),
            Arrival::Conflict => {
                let decision = match &self.config.resolver {
                    None => None,
                    Some(resolver) => {
                        // A single key is looked up as stored (numeric ids as numbers).
                        let local_key = match config.primary_key {
                            PrimaryKey::Composite(_) => key.clone(),
                            PrimaryKey::Single(_) => coerce_record_id(&record.record_id),
                        };
                        let local = tx.get(&remote.collection, &local_key).await?;
                        Some(resolver.resolve(&remote, local.as_ref()).await?)
                    }
                };
                Plan::resolve(remote.clone(), key, &ops, decision)
            }
        };
        match plan.skipped {
            Skipped::Keep => {}
            Skipped::Remember => {
                self.store
                    .upsert_skipped_event(sql, &record, &remote)
                    .await?;
                if let Some(keys) = skipped {
                    keys.borrow_mut().insert(record_string.clone());
                }
            }
            Skipped::Forget => {
                let stored_one =
                    skipped.is_none_or(|keys| keys.borrow_mut().remove(&record_string));
                if stored_one {
                    self.store
                        .remove_skipped_events(sql, core::slice::from_ref(&record))
                        .await?;
                }
            }
        }
        if let Some(rev) = plan.store_rev {
            self.store.upsert_revision(sql, &record, rev).await?;
        }
        if plan.delete_pending {
            let ids: Vec<&str> = pending.iter().map(|event| event.id.as_str()).collect();
            self.store.delete_events(sql, &ids).await?;
        }
        if let Some(op) = plan.append {
            let event = StoredEvent {
                id: self.host().random_id(),
                collection: record.collection.clone(),
                record_id: record.record_id.clone(),
                op,
                created_at: self.host().now() as i64,
            };
            self.store.append_events(sql, &[event]).await?;
            pending_records.borrow_mut().insert(record_string);
        }
        Ok((plan.apply, plan.needs_push, record))
    }

    // ---- pull ----

    fn is_active(&self, channel: usize, stream: u64) -> bool {
        let state = self.state.borrow();
        let ch = &state.channels[channel];
        ch.session.is_some() && ch.stream == Some(stream)
    }

    /// Open a new pull stream from the saved checkpoints.
    async fn connect(self: Rc<Inner>, channel: usize) {
        let stream = {
            let mut state = self.state.borrow_mut();
            if state.channels[channel].session.is_none() || state.channels[channel].connecting {
                return;
            }
            state.streams += 1;
            let stream = state.streams;
            let ch = &mut state.channels[channel];
            ch.connecting = true;
            ch.stream = Some(stream);
            stream
        };
        let config = &self.config.channels[channel];
        self.report(&config.collections, &PullEvent::Started);
        let opened = self.open_stream(channel, stream).await;
        let active = self.is_active(channel, stream);
        match opened {
            Ok(Some(subscription)) if active => {
                let mut state = self.state.borrow_mut();
                let ch = &mut state.channels[channel];
                ch.subscription = Some(subscription);
                ch.reconnect_delay = FIRST_BACKOFF_MS;
                drop(state);
                self.observer().sync_success();
            }
            Ok(subscription) => {
                if let Some(subscription) = subscription {
                    subscription.close();
                }
                // It failed while connecting, when a reconnect that fired was skipped.
                self.schedule_reconnect(channel);
            }
            Err(error) => {
                self.fail_stream(channel, stream, &error);
                self.schedule_reconnect(channel);
            }
        }
        self.state.borrow_mut().channels[channel].connecting = false;
    }

    async fn open_stream(
        self: &Rc<Inner>,
        channel: usize,
        stream: u64,
    ) -> Result<Option<Box<dyn Subscription>>, HostError> {
        let config = &self.config.channels[channel];
        let mut checkpoints = Vec::new();
        for collection in &config.collections {
            if let Some(checkpoint) = self
                .store
                .checkpoint(self.config.db.sql(), collection)
                .await?
            {
                checkpoints.push((collection.clone(), checkpoint));
            }
        }
        if !self.is_active(channel, stream) {
            return Ok(None);
        }
        let sink = PullSink {
            inner: Rc::downgrade(self),
            channel,
            stream,
        };
        Ok(Some(config.transport.pull(checkpoints, sink).await?))
    }

    /// The stream failed: report it stopped, close it and reconnect after a backoff.
    fn stream_error(self: &Rc<Inner>, channel: usize, stream: u64, error: &HostError) {
        if self.is_active(channel, stream) {
            self.report(
                &self.config.channels[channel].collections,
                &PullEvent::Stopped,
            );
        }
        self.fail_stream(channel, stream, error);
    }

    fn fail_stream(self: &Rc<Inner>, channel: usize, stream: u64, error: &HostError) {
        if self.session(channel).is_none() {
            return;
        }
        self.observer().sync_error(error);
        let subscription = {
            let mut state = self.state.borrow_mut();
            let ch = &mut state.channels[channel];
            // A stream that already failed has been replaced; its errors are only reported.
            if ch.stream != Some(stream) {
                return;
            }
            ch.stream = None;
            ch.subscription.take()
        };
        if let Some(subscription) = subscription {
            subscription.close();
        }
        self.schedule_reconnect(channel);
    }

    fn schedule_reconnect(self: &Rc<Inner>, channel: usize) {
        let (session, delay) = {
            let mut state = self.state.borrow_mut();
            let ch = &mut state.channels[channel];
            if ch.session.is_none()
                || ch.reconnect_timer.is_some() && ch.reconnect_timer == ch.session
            {
                return;
            }
            ch.reconnect_timer = ch.session;
            let delay = ch.reconnect_delay;
            ch.reconnect_delay = (delay * 2).min(MAX_BACKOFF_MS);
            (ch.session, delay)
        };
        let inner = self.clone();
        let sleep = self.host().sleep(delay);
        self.host().spawn(Box::pin(async move {
            sleep.await;
            {
                let mut state = inner.state.borrow_mut();
                let ch = &mut state.channels[channel];
                if ch.reconnect_timer != session || ch.session != session {
                    return;
                }
                ch.reconnect_timer = None;
            }
            inner.connect(channel).await;
        }));
    }

    fn enqueue(self: &Rc<Inner>, channel: usize, task: PullTask) {
        {
            let mut state = self.state.borrow_mut();
            let ch = &mut state.channels[channel];
            ch.queue.push_back(task);
            if ch.draining {
                return;
            }
            ch.draining = true;
        }
        let inner = self.clone();
        self.host()
            .spawn(Box::pin(async move { inner.drain(channel).await }));
    }

    /// Commit the channel's pulled batches and signals in the order delivered.
    async fn drain(self: Rc<Inner>, channel: usize) {
        loop {
            let task = {
                let mut state = self.state.borrow_mut();
                let ch = &mut state.channels[channel];
                match ch.queue.pop_front() {
                    Some(task) => task,
                    None => {
                        ch.draining = false;
                        return;
                    }
                }
            };
            match task {
                PullTask::Batch {
                    stream,
                    changes,
                    checkpoints,
                    preview,
                } => {
                    if !self.may_commit() || !self.is_active(channel, stream) {
                        continue;
                    }
                    match self
                        .commit_pulled(channel, stream, changes, checkpoints, preview)
                        .await
                    {
                        Ok(true) => self.schedule_push(channel),
                        Ok(false) => {}
                        // A failed batch fails its stream, which reopens from the saved checkpoint.
                        Err(error) => self.stream_error(channel, stream, &error),
                    }
                }
                PullTask::Signal {
                    stream,
                    collections,
                    signal,
                } => {
                    if !self.may_commit() || !self.is_active(channel, stream) {
                        continue;
                    }
                    let at = self.host().now();
                    let event = match signal {
                        Signal::CaughtUp => PullEvent::CaughtUp { at },
                        Signal::Previewed(has_data) => PullEvent::Previewed { has_data },
                        Signal::Count(total) => PullEvent::Count { total },
                    };
                    self.report(&collections, &event);
                }
            }
        }
    }

    /// Apply one pulled batch and save its checkpoints, in chunks of
    /// [`PULL_COMMIT_CHUNK_SIZE`]; only the last saves the checkpoints. Stops between chunks
    /// once the stream is no longer active. Resolves whether the outbox gained a write.
    async fn commit_pulled(
        &self,
        channel: usize,
        stream: u64,
        changes: Vec<Event>,
        checkpoints: Vec<(String, String)>,
        preview: bool,
    ) -> Result<bool, HostError> {
        let mut needs_push = false;
        let mut offset = 0;
        loop {
            let end = (offset + PULL_COMMIT_CHUNK_SIZE).min(changes.len());
            let last = end == changes.len();
            let saved: &[(String, String)] = if last { &checkpoints } else { &[] };
            needs_push |= self
                .commit_chunk(&changes[offset..end], saved, preview)
                .await?;
            if last {
                break;
            }
            offset = end;
            self.host().sleep(0).await;
            if !self.may_commit() || !self.is_active(channel, stream) {
                return Ok(needs_push);
            }
        }
        self.observer().sync_success();
        Ok(needs_push)
    }

    async fn commit_chunk(
        &self,
        changes: &[Event],
        checkpoints: &[(String, String)],
        preview: bool,
    ) -> Result<bool, HostError> {
        let applied = RefCell::new(Vec::new());
        let needs_push = RefCell::new(false);
        let (this, applied_ref, needs_ref) = (self, &applied, &needs_push);
        self.config
            .db
            .transaction(Box::new(move |tx| {
                Box::pin(async move {
                    applied_ref.borrow_mut().clear();
                    needs_ref.replace(false);
                    let sql = tx.sql();
                    let skipped = this.store.skipped_events(sql, Scope::All).await?;
                    let keys = RefCell::new(
                        skipped
                            .iter()
                            .map(|entry| entry.key.to_key_string())
                            .collect(),
                    );
                    let pending = RefCell::new(this.store.pending_records(sql).await?);
                    for event in changes {
                        let (resolved, push, _) = this
                            .reconcile(&tx, event.clone(), Some(&keys), &pending, false)
                            .await?;
                        if push {
                            needs_ref.replace(true);
                        }
                        if let Some(resolved) = resolved {
                            tx.apply(&resolved).await?;
                            applied_ref.borrow_mut().push(resolved);
                        }
                    }
                    for (collection, checkpoint) in checkpoints {
                        this.store
                            .save_checkpoint(sql, collection, Some(checkpoint))
                            .await?;
                    }
                    Ok(())
                })
            }))
            .await?;
        self.announce(applied.into_inner());
        let mut counts: Vec<(&str, u64)> = checkpoints
            .iter()
            .map(|(name, _)| (name.as_str(), 0))
            .collect();
        for event in changes {
            let add = if preview { 0 } else { 1 };
            match counts
                .iter_mut()
                .find(|(name, _)| *name == event.collection)
            {
                Some(entry) => entry.1 += add,
                None => counts.push((&event.collection, add)),
            }
        }
        let at = self.host().now();
        for (name, count) in counts {
            self.observer()
                .pull_state(name, &PullEvent::Committed { count, at });
        }
        Ok(needs_push.into_inner())
    }
}
