//! Sync adapters written in the app's language, as transports of the client.

use std::collections::HashSet;
use std::pin::pin;
use std::sync::Arc;

use ezsync::core::engine::{
    LocalFuture, PullSink, PushError, PushRequest, Subscription, Transport,
};
use ezsync::core::host::{HostError, HostFuture};
use ezsync::core::{Event, KeyConfig, Op, Value};
use ezsync::{from_core, to_core};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::types::{ChangeKind, SyncError};

/// A row or a deletion that the app's server sent.
#[derive(Clone, Debug, uniffi::Enum)]
pub enum ServerChange {
    /// The record has these fields now.
    Save {
        /// The collection.
        collection: String,
        /// The fields as JSON, with the key's. Fields left out keep their value.
        row: String,
        /// The record's revision, on a server that keeps them.
        rev: Option<u64>,
    },
    /// The record is gone.
    Delete {
        /// The collection.
        collection: String,
        /// The key as JSON.
        key: String,
        /// The record's revision, on a server that keeps them.
        rev: Option<u64>,
    },
}

impl ServerChange {
    fn into_event(self, collections: &[String]) -> Result<Event, SyncError> {
        let (collection, json, rev, is_row) = match self {
            ServerChange::Save {
                collection,
                row,
                rev,
            } => (collection, row, rev, true),
            ServerChange::Delete {
                collection,
                key,
                rev,
            } => (collection, key, rev, false),
        };
        if !collections.contains(&collection) {
            return Err(SyncError::new(format!(
                "ez_sync: this adapter does not sync \"{collection}\""
            )));
        }
        let value = to_core(&serde_json::from_str(&json)?);
        let op = match is_row {
            true if value.as_object().is_none() => {
                return Err(SyncError::new("ez_sync: a row must be an object"))
            }
            true => Op::Update(value),
            false => Op::Delete(value),
        };
        Ok(Event::new(collection, op).with_rev(rev))
    }
}

/// A saved position in a collection's changes.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Checkpoint {
    /// The collection.
    pub collection: String,
    /// The position, in the adapter's own words.
    pub value: String,
}

/// A write to send.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PendingWrite {
    /// Its id, the same each time it is sent.
    pub id: String,
    /// The collection.
    pub collection: String,
    /// What it does.
    pub kind: ChangeKind,
    /// The key as text, or a JSON array of a composite key's values.
    pub record_id: String,
    /// The key as JSON.
    pub key: String,
    /// The fields to write as JSON; none on a delete.
    pub row: Option<String>,
    /// The record's next revision, on a server that keeps them.
    pub rev: Option<u64>,
}

impl PendingWrite {
    fn new(event: &Event, keys: &[KeyConfig]) -> Result<PendingWrite, HostError> {
        let error = |error: &dyn ToString| HostError(error.to_string());
        let keys = keys
            .iter()
            .find(|keys| keys.collection == event.collection)
            .ok_or_else(|| HostError(format!("unknown collection {}", event.collection)))?;
        let (kind, row, key) = match &event.op {
            Op::Create(row) => (ChangeKind::Create, Some(row), None),
            Op::Update(row) => (ChangeKind::Update, Some(row), None),
            Op::Delete(key) => (ChangeKind::Delete, None, Some(key.clone())),
        };
        let key = match row.and_then(Value::as_object) {
            Some(row) => keys.key_of(row).map_err(|cause| error(&cause))?,
            None => key,
        };
        Ok(PendingWrite {
            id: event.event_id.clone().unwrap_or_default(),
            collection: event.collection.clone(),
            kind,
            record_id: keys
                .record_id(key.as_ref())
                .map_err(|cause| error(&cause))?,
            key: from_core(&key.unwrap_or_default()).to_string(),
            row: row.map(|row| from_core(row).to_string()),
            rev: event.rev,
        })
    }
}

/// Why a push failed.
#[derive(Clone, Debug, thiserror::Error, uniffi::Error)]
pub enum PushFailure {
    /// For now: it is sent again later.
    #[error("{reason}")]
    Failed {
        /// What went wrong.
        reason: String,
    },
    /// For good: sending the same writes again would fail too.
    #[error("{reason}")]
    Rejected {
        /// The server's reason.
        reason: String,
    },
    /// Another device changed these records first.
    #[error("another device changed the records first")]
    Conflict {
        /// What the server has, with revisions.
        records: Vec<ServerChange>,
    },
}

impl From<uniffi::UnexpectedUniFFICallbackError> for PushFailure {
    fn from(error: uniffi::UnexpectedUniFFICallbackError) -> PushFailure {
        PushFailure::Failed {
            reason: error.reason,
        }
    }
}

/// Syncs collections with a server of the app's choice. Called on any thread.
#[uniffi::export(with_foreign)]
#[async_trait::async_trait]
pub trait SyncAdapter: Send + Sync {
    /// Deliver the server's changes to `stream`, for as long as there may be more. Cancelled when
    /// syncing stops. Returning means that everything was delivered; an error starts it again
    /// later, from the saved checkpoints.
    async fn pull(&self, stream: Arc<PullStream>) -> Result<(), SyncError>;

    /// Send writes. Returning means that the server saved all of them.
    async fn push(&self, batch: Arc<PushBatch>) -> Result<(), PushFailure>;
}

enum Delivery {
    Changes {
        changes: Vec<Event>,
        checkpoints: Vec<(String, String)>,
        preview: bool,
    },
    CaughtUp(Option<Vec<String>>),
    Previewed(String, bool),
    Count(String, u64),
    Failed(String),
}

impl Delivery {
    fn deliver(self, sink: &PullSink) {
        match self {
            Delivery::Changes {
                changes,
                checkpoints,
                preview,
            } => sink.commit(changes, checkpoints, preview),
            Delivery::CaughtUp(collections) => sink.caught_up(collections),
            Delivery::Previewed(collection, has_data) => sink.previewed(&collection, has_data),
            Delivery::Count(collection, total) => sink.count(&collection, total),
            Delivery::Failed(reason) => sink.error(HostError(reason)),
        }
    }
}

/// Where a pull delivers, from any thread and in order. Deliveries after it ended are dropped.
#[derive(uniffi::Object)]
pub struct PullStream {
    collections: Vec<String>,
    checkpoints: Vec<Checkpoint>,
    deliveries: mpsc::UnboundedSender<Delivery>,
}

impl PullStream {
    fn send(&self, delivery: Delivery) {
        let _ = self.deliveries.send(delivery);
    }
}

#[uniffi::export]
impl PullStream {
    /// The collections to pull.
    pub fn collections(&self) -> Vec<String> {
        self.collections.clone()
    }

    /// The last saved checkpoints; none for a collection pulled for the first time.
    pub fn checkpoints(&self) -> Vec<Checkpoint> {
        self.checkpoints.clone()
    }

    /// Save changes and checkpoints in one transaction. Fails without saving anything when a
    /// change cannot be read.
    pub fn commit(
        &self,
        changes: Vec<ServerChange>,
        checkpoints: Vec<Checkpoint>,
        preview: bool,
    ) -> Result<(), SyncError> {
        let changes = changes
            .into_iter()
            .map(|change| change.into_event(&self.collections))
            .collect::<Result<_, _>>()?;
        let checkpoints = checkpoints
            .into_iter()
            .map(|checkpoint| (checkpoint.collection, checkpoint.value))
            .collect();
        self.send(Delivery::Changes {
            changes,
            checkpoints,
            preview,
        });
        Ok(())
    }

    /// Everything the server has now was delivered, for these collections or for all.
    pub fn caught_up(&self, collections: Option<Vec<String>>) {
        self.send(Delivery::CaughtUp(collections));
    }

    /// A preview of a collection was delivered.
    pub fn previewed(&self, collection: String, has_data: bool) {
        self.send(Delivery::Previewed(collection, has_data));
    }

    /// How many changes this pull of a collection brings.
    pub fn count(&self, collection: String, total: u64) {
        self.send(Delivery::Count(collection, total));
    }

    /// The pull failed. It is cancelled, and started again later.
    pub fn fail(&self, reason: String) {
        self.send(Delivery::Failed(reason));
    }
}

/// Writes for the server, in the order they were made.
#[derive(uniffi::Object)]
pub struct PushBatch {
    client_id: String,
    writes: Vec<PendingWrite>,
    accepted: mpsc::UnboundedSender<Accepted>,
}

struct Accepted {
    ids: Vec<String>,
    done: oneshot::Sender<Result<(), SyncError>>,
}

#[uniffi::export]
impl PushBatch {
    /// This database's id: the same on every push, and another one on every device.
    pub fn client_id(&self) -> String {
        self.client_id.clone()
    }

    /// The writes.
    pub fn writes(&self) -> Vec<PendingWrite> {
        self.writes.clone()
    }

    /// The server saved these writes, so they are not sent again even if the rest fails.
    pub async fn accept(&self, ids: Vec<String>) -> Result<(), SyncError> {
        let (done, answer) = oneshot::channel();
        let ended = || SyncError::new("ez_sync: the push has ended");
        self.accepted
            .send(Accepted { ids, done })
            .map_err(|_| ended())?;
        answer.await.map_err(|_| ended())?
    }
}

/// An adapter as the client's transport.
pub(crate) struct AdapterTransport {
    pub(crate) adapter: Arc<dyn SyncAdapter>,
    pub(crate) keys: Vec<KeyConfig>,
}

impl AdapterTransport {
    fn collections(&self) -> Vec<String> {
        self.keys
            .iter()
            .map(|keys| keys.collection.clone())
            .collect()
    }

    fn push_error(&self, failure: PushFailure) -> PushError {
        match failure {
            PushFailure::Failed { reason } => PushError::Failed(HostError(reason)),
            PushFailure::Rejected { reason } => PushError::Rejected(HostError(reason)),
            PushFailure::Conflict { records } => {
                let collections = self.collections();
                let records = records
                    .into_iter()
                    .map(|record| record.into_event(&collections))
                    .collect::<Result<_, _>>();
                match records {
                    Ok(records) => PushError::Conflict(records),
                    Err(error) => PushError::Failed(HostError(error.to_string())),
                }
            }
        }
    }
}

/// Removes the events with these ids from the outbox, those not removed before.
async fn accept(
    request: &PushRequest<'_>,
    ids: Option<&[String]>,
    accepted: &mut HashSet<String>,
) -> Result<(), HostError> {
    let events: Vec<Event> = request
        .events
        .iter()
        .filter(|event| {
            event
                .event_id
                .as_ref()
                .is_some_and(|id| ids.is_none_or(|ids| ids.contains(id)) && !accepted.contains(id))
        })
        .cloned()
        .collect();
    if events.is_empty() {
        return Ok(());
    }
    request.ack.acknowledge(&events).await?;
    accepted.extend(events.into_iter().filter_map(|event| event.event_id));
    Ok(())
}

impl Transport for AdapterTransport {
    fn push<'a>(&'a self, request: PushRequest<'a>) -> LocalFuture<'a, Result<(), PushError>> {
        Box::pin(async move {
            let writes = request
                .events
                .iter()
                .map(|event| PendingWrite::new(event, &self.keys))
                .collect::<Result<_, _>>()
                .map_err(PushError::Rejected)?;
            // Kept here too, so that the channel stays open until the push ends.
            let (accepted, mut inbox) = mpsc::unbounded_channel();
            let batch = Arc::new(PushBatch {
                client_id: request.client_id.into(),
                writes,
                accepted: accepted.clone(),
            });
            let mut done = HashSet::new();
            let mut push = self.adapter.push(batch);
            let result = loop {
                tokio::select! {
                    biased;
                    Some(Accepted { ids, done: answer }) = inbox.recv() => {
                        let saved = accept(&request, Some(&ids), &mut done).await;
                        let _ = answer.send(saved.map_err(|error| SyncError::new(error.0)));
                    }
                    result = &mut push => break result,
                }
            };
            result.map_err(|failure| self.push_error(failure))?;
            accept(&request, None, &mut done).await?;
            Ok(())
        })
    }

    fn pull<'a>(
        &'a self,
        checkpoints: Vec<(String, String)>,
        sink: PullSink,
    ) -> HostFuture<'a, Box<dyn Subscription>> {
        let (deliveries, mut inbox) = mpsc::unbounded_channel();
        let stream = Arc::new(PullStream {
            collections: self.collections(),
            checkpoints: checkpoints
                .into_iter()
                .map(|(collection, value)| Checkpoint { collection, value })
                .collect(),
            deliveries: deliveries.clone(),
        });
        let adapter = self.adapter.clone();
        let task = tokio::task::spawn_local(async move {
            let ended = async move {
                deliveries.send(match adapter.pull(stream).await {
                    Ok(()) => Delivery::CaughtUp(None),
                    Err(error) => Delivery::Failed(error.to_string()),
                })
            };
            let mut ended = pin!(ended);
            let mut pulling = true;
            // What was delivered goes first: `ended` reports through the same queue.
            loop {
                tokio::select! {
                    delivery = inbox.recv() => match delivery {
                        Some(delivery) => delivery.deliver(&sink),
                        None => break,
                    },
                    _ = &mut ended, if pulling => pulling = false,
                }
            }
        });
        Box::pin(async { Ok(Box::new(Pull(task)) as Box<dyn Subscription>) })
    }
}

/// A running pull. Ending its task cancels the app's.
struct Pull(JoinHandle<()>);

impl Subscription for Pull {
    fn close(self: Box<Self>) {
        self.0.abort();
    }
}
