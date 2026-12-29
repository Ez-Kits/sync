//! What crosses between the engine and the Swift and Kotlin libraries.

use std::sync::Arc;

use ezsync::core::{KeyConfig, Op, PrimaryKey};
use ezsync::{to_core, CollectionPullState, SyncEvent};

use crate::adapter::SyncAdapter;

/// A failure, with a message for the developer.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error, uniffi::Error)]
pub enum SyncError {
    /// The client, the app's resolver or its token provider failed.
    #[error("{reason}")]
    Failed {
        /// What went wrong.
        reason: String,
    },
}

impl SyncError {
    pub(crate) fn new(reason: impl ToString) -> SyncError {
        SyncError::Failed {
            reason: reason.to_string(),
        }
    }
}

impl From<ezsync::Error> for SyncError {
    fn from(error: ezsync::Error) -> SyncError {
        SyncError::new(error)
    }
}

impl From<serde_json::Error> for SyncError {
    fn from(error: serde_json::Error) -> SyncError {
        SyncError::new(error)
    }
}

impl From<uniffi::UnexpectedUniFFICallbackError> for SyncError {
    fn from(error: uniffi::UnexpectedUniFFICallbackError) -> SyncError {
        SyncError::new(error.reason)
    }
}

/// A synced collection.
#[derive(Clone, Debug, uniffi::Record)]
pub struct CollectionConfig {
    /// Its name, as the server knows it.
    pub name: String,
    /// The primary key's fields: one, or several for a composite key.
    pub key: Vec<String>,
    /// The table that holds its rows; JSON documents without one.
    pub table: Option<TableConfig>,
}

/// A table with a column for each field to keep.
#[derive(Clone, Debug, uniffi::Record)]
pub struct TableConfig {
    /// Its name.
    pub name: String,
    /// The columns that hold `0` or `1` for a boolean, next to those declared as `BOOLEAN`.
    pub booleans: Vec<String>,
    /// The columns that hold JSON text, next to those declared as `JSON`.
    pub json: Vec<String>,
}

impl From<&TableConfig> for ezsync::Table {
    fn from(config: &TableConfig) -> ezsync::Table {
        let table = ezsync::Table::new(config.name.as_str());
        let table = config.booleans.iter().fold(table, ezsync::Table::boolean);
        config.json.iter().fold(table, ezsync::Table::json)
    }
}

impl CollectionConfig {
    pub(crate) fn primary_key(&self) -> PrimaryKey {
        match self.key.as_slice() {
            [field] => PrimaryKey::Single(field.clone()),
            fields => PrimaryKey::Composite(fields.to_vec()),
        }
    }
}

/// How to open an engine.
#[derive(Clone, Debug, uniffi::Record)]
pub struct EngineConfig {
    /// The database file; in memory without one.
    pub path: Option<String>,
    /// The client's collections.
    pub collections: Vec<CollectionConfig>,
    /// SQL that creates and changes the app's tables; each runs once per database, in order.
    pub migrations: Vec<String>,
}

/// The rows a query found, by position. Two columns can have the same name.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct QueryRows {
    /// The names of the columns, in `SELECT` order.
    pub columns: Vec<String>,
    /// The rows as a JSON array of arrays.
    pub rows: String,
}

/// Where collections sync. One without a server stays on the device.
#[derive(uniffi::Enum)]
pub enum Server {
    /// A Durable Object.
    DurableObject {
        /// The collections; without them, every one that no other server syncs.
        collections: Option<Vec<String>>,
        /// Its sync route, `https://` or `wss://`.
        url: String,
        /// Gets the tokens it checks.
        tokens: Arc<dyn TokenProvider>,
    },
    /// Anything else, through the app's adapter.
    Custom {
        /// The collections; without them, every one that no other server syncs.
        collections: Option<Vec<String>>,
        /// Whether the server keeps and checks a revision of each record.
        keeps_revisions: bool,
        /// The adapter.
        adapter: Arc<dyn SyncAdapter>,
    },
}

/// One local write. `row` and `key` are JSON; a composite key is an object of its fields.
#[derive(Clone, Debug, uniffi::Enum)]
pub enum Write {
    /// Insert a row.
    Insert {
        /// The collection.
        collection: String,
        /// The whole row.
        row: String,
    },
    /// Write fields over a stored row.
    Update {
        /// The collection.
        collection: String,
        /// The fields, with the key's.
        row: String,
    },
    /// Delete a record by key.
    Delete {
        /// The collection.
        collection: String,
        /// The key.
        key: String,
    },
    /// Delete the record a row belongs to.
    DeleteRow {
        /// The collection.
        collection: String,
        /// A row with at least the key's fields.
        row: String,
    },
}

impl Write {
    /// The write as the client takes it.
    pub(crate) fn into_op(
        self,
        collections: &[CollectionConfig],
    ) -> Result<(String, Op), SyncError> {
        let json =
            |text: &str| -> Result<_, SyncError> { Ok(to_core(&serde_json::from_str(text)?)) };
        Ok(match self {
            Write::Insert { collection, row } => (collection, Op::Create(json(&row)?)),
            Write::Update { collection, row } => (collection, Op::Update(json(&row)?)),
            Write::Delete { collection, key } => (collection, Op::Delete(json(&key)?)),
            Write::DeleteRow { collection, row } => {
                let primary_key = collections
                    .iter()
                    .find(|config| config.name == collection)
                    .map(CollectionConfig::primary_key)
                    .unwrap_or_default();
                let row = json(&row)?;
                let key = row
                    .as_object()
                    .map(|row| KeyConfig::new(collection.as_str(), primary_key).key_of(row))
                    .transpose()
                    .map_err(SyncError::new)?
                    .flatten()
                    .unwrap_or_default();
                (collection, Op::Delete(key))
            }
        })
    }
}

/// What a change does to its record.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ChangeKind {
    /// A new record.
    Create,
    /// New values for a record.
    Update,
    /// The record is deleted.
    Delete,
}

/// A change to one record.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Change {
    /// The collection.
    pub collection: String,
    /// The key as text, or a JSON array of a composite key's values.
    pub record_id: String,
    /// What it does.
    pub kind: ChangeKind,
    /// The row's fields as JSON; none on a delete.
    pub row: Option<String>,
}

impl From<&ezsync::Change> for Change {
    fn from(change: &ezsync::Change) -> Change {
        Change {
            collection: change.collection.clone(),
            record_id: change.record_id.clone(),
            kind: match change.kind {
                ezsync::ChangeKind::Create => ChangeKind::Create,
                ezsync::ChangeKind::Update => ChangeKind::Update,
                ezsync::ChangeKind::Delete => ChangeKind::Delete,
            },
            row: change.data.as_ref().map(ToString::to_string),
        }
    }
}

/// The progress of a collection's pull.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct PullState {
    /// Local data can be shown: it was pulled before, or the pull caught up.
    pub available: bool,
    /// Whether the server has data for the collection, once known.
    pub has_remote_data: Option<bool>,
    /// The server's current data is here.
    pub caught_up: bool,
    /// Changes applied by the current pull.
    pub pulled: u64,
    /// Changes the current pull will apply, when the server counted them.
    pub total: Option<u64>,
    /// When a pull last brought something, in milliseconds since the epoch.
    pub last_pulled_at: Option<f64>,
}

impl From<CollectionPullState> for PullState {
    fn from(state: CollectionPullState) -> PullState {
        PullState {
            available: state.available,
            has_remote_data: state.has_remote_data,
            caught_up: state.caught_up,
            pulled: state.pulled,
            total: state.total,
            last_pulled_at: state.last_pulled_at,
        }
    }
}

/// Something the client did or saw.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum EngineEvent {
    /// Local writes were saved.
    LocalChanges {
        /// The changes.
        changes: Vec<Change>,
    },
    /// Changes from the server were saved.
    RemoteChanges {
        /// The changes.
        changes: Vec<Change>,
    },
    /// A push or a pulled batch went through.
    Synced,
    /// A push or pull failed; it is retried.
    Failed {
        /// What went wrong.
        reason: String,
    },
    /// The server refused a write for good.
    WriteRejected {
        /// The write's id.
        write_id: String,
        /// Its collection.
        collection: String,
        /// The server's reason.
        reason: String,
    },
    /// Writes were pushed, or set aside after a refusal.
    OutboxChanged,
    /// A collection's pull progressed.
    PullProgress {
        /// The collection.
        collection: String,
        /// Its state now.
        state: PullState,
    },
    /// Too much happened at once and some events were dropped: read everything again.
    Missed,
}

impl From<SyncEvent> for EngineEvent {
    fn from(event: SyncEvent) -> EngineEvent {
        let all = |changes: &[ezsync::Change]| changes.iter().map(Change::from).collect();
        match event {
            SyncEvent::LocalChanges(changes) => EngineEvent::LocalChanges {
                changes: all(&changes),
            },
            SyncEvent::RemoteChanges(changes) => EngineEvent::RemoteChanges {
                changes: all(&changes),
            },
            SyncEvent::Synced => EngineEvent::Synced,
            SyncEvent::Error(reason) => EngineEvent::Failed { reason },
            SyncEvent::PushRejected {
                event_id,
                collection,
                error,
            } => EngineEvent::WriteRejected {
                write_id: event_id,
                collection,
                reason: error,
            },
            SyncEvent::OutboxChanged => EngineEvent::OutboxChanged,
            SyncEvent::PullState { collection, state } => EngineEvent::PullProgress {
                collection,
                state: state.into(),
            },
        }
    }
}

/// A server change to a record with local writes not pushed yet.
#[derive(Clone, Debug, uniffi::Record)]
pub struct Conflict {
    /// The server's change.
    pub remote: Change,
    /// The local row as JSON, if the record has one.
    pub local: Option<String>,
}

/// What to do about a conflict.
#[derive(Clone, Debug, uniffi::Enum)]
pub enum Resolution {
    /// Keep the local writes and push them.
    Local,
    /// Take the server's change and drop the local writes.
    Remote,
    /// Save and push this row instead.
    Merge {
        /// The merged row as JSON.
        row: String,
    },
}

/// Gets every event, in order, on the engine's thread: return at once.
#[uniffi::export(with_foreign)]
pub trait EventListener: Send + Sync {
    /// Something happened.
    fn on_event(&self, event: EngineEvent);
}

/// Decides conflicts, on the engine's thread, which waits: it must not call the engine.
#[uniffi::export(with_foreign)]
pub trait ConflictResolver: Send + Sync {
    /// Decide one. An error fails the pulled batch, which is pulled again later.
    fn resolve(&self, conflict: Conflict) -> Result<Resolution, SyncError>;
}

/// Gets the token the app's server verifies, on every connect and refresh.
#[uniffi::export(with_foreign)]
#[async_trait::async_trait]
pub trait TokenProvider: Send + Sync {
    /// A valid token. An error fails the connection, which is tried again later.
    async fn token(&self) -> Result<String, SyncError>;
}
