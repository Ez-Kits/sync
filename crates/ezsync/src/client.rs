//! The native client: typed collections over the engine, local writes, and sync events.

use std::cell::{Cell, RefCell};
use std::fmt;
use std::path::PathBuf;
use std::rc::Rc;

use ezsync_core::engine::{
    ChannelConfig, Database, Engine, EngineConfig, Observer, Resolver, Transport, TxBody,
};
use ezsync_core::host::{Dialect, HostError, HostFuture};
use ezsync_core::pull_state::{CollectionPullState, PullEvent, PullStates};
use ezsync_core::store::{Scope, StoredEvent};
use ezsync_core::{Decision, Event, KeyConfig, KeyError, Op, PrimaryKey, Value};
use serde::de::DeserializeOwned;
use serde::Serialize;
use tokio::sync::broadcast;

use crate::runtime::{now, random_id, TokioHost};
use crate::sqlite::{Db, Sqlite, ROWS_SCHEMA};
use crate::value::{from_core, to_core};

/// A synced collection: a serde row type with a name and a primary key. Derive it with
/// `#[derive(Collection)]`, naming the collection with `#[ezsync(name = "todos")]` (default:
/// the type's name in snake_case) and its key with `#[ezsync(key = "id")]` or
/// `#[ezsync(key("a", "b"))]` (default: `id`).
pub trait Collection: Serialize + DeserializeOwned {
    /// The collection's name, as the server knows it.
    const NAME: &'static str;
    /// The primary key's fields: one, or several for a composite key.
    const KEY: &'static [&'static str];

    /// The primary key as the core describes it.
    fn primary_key() -> PrimaryKey {
        match Self::KEY {
            [field] => PrimaryKey::Single((*field).into()),
            fields => PrimaryKey::Composite(fields.iter().map(|field| (*field).into()).collect()),
        }
    }
}

/// A failure of the client: SQL, a row that does not fit its type, or an unknown collection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

impl From<HostError> for Error {
    fn from(error: HostError) -> Error {
        Error(error.0)
    }
}

impl From<KeyError> for Error {
    fn from(error: KeyError) -> Error {
        Error(error.to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Error {
        Error(error.to_string())
    }
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Error {
        Error(error.to_string())
    }
}

/// What a change does to its record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangeKind {
    /// A new record.
    Create,
    /// Fields of a record (a whole row when pulled).
    Update,
    /// The record is deleted.
    Delete,
}

/// A change to one record, local or pulled.
#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    /// The collection.
    pub collection: String,
    /// The record id: the key as a string, or a JSON array of a composite key's values.
    pub record_id: String,
    /// What it does.
    pub kind: ChangeKind,
    /// The row's fields; `None` on a delete.
    pub data: Option<serde_json::Value>,
    /// The record's revision, when the transport keeps revisions.
    pub rev: Option<u64>,
}

impl Change {
    fn from_event(event: &Event, keys: &KeyConfig) -> Change {
        let (kind, data) = match &event.op {
            Op::Create(data) => (ChangeKind::Create, Some(data)),
            Op::Update(data) => (ChangeKind::Update, Some(data)),
            Op::Delete(_) => (ChangeKind::Delete, None),
        };
        let key = match &event.op {
            Op::Delete(key) => Some(key.clone()),
            Op::Create(data) | Op::Update(data) => data
                .as_object()
                .and_then(|row| keys.key_of(row).ok().flatten()),
        };
        Change {
            collection: event.collection.clone(),
            record_id: keys.record_id(key.as_ref()).unwrap_or_default(),
            kind,
            data: data.map(from_core),
            rev: event.rev,
        }
    }
}

/// Something the client did or saw; see [`Client::subscribe`].
#[derive(Clone, Debug, PartialEq)]
pub enum SyncEvent {
    /// Local writes committed.
    LocalChanges(Vec<Change>),
    /// Pulled changes committed to the synced rows.
    RemoteChanges(Vec<Change>),
    /// A push or a pulled batch went through.
    Synced,
    /// A push or pull failed; it is retried.
    Error(String),
    /// The server refused a write for good: it is parked until retried or discarded.
    PushRejected {
        /// The outbox event.
        event_id: String,
        /// Its collection.
        collection: String,
        /// The server's reason.
        error: String,
    },
    /// Writes left the outbox or were parked.
    OutboxChanged,
    /// A collection's pull progressed.
    PullState {
        /// The collection.
        collection: String,
        /// Its state now.
        state: CollectionPullState,
    },
}

/// A remote change to a record with local writes not yet pushed.
#[derive(Debug)]
pub struct Conflict<'a> {
    /// The pulled change.
    pub remote: &'a Change,
    /// The local row, if the record has one.
    pub local: Option<&'a serde_json::Value>,
}

/// A resolver's decision.
#[derive(Clone, Debug, PartialEq)]
pub enum Resolution {
    /// Keep the local writes; they are pushed later.
    Local,
    /// Take the remote change and drop the local writes.
    Remote,
    /// Store and push this row instead.
    Merge(serde_json::Value),
}

impl From<Decision> for Resolution {
    /// A decision of the core's built-in policies (`ezsync::core::policy`).
    fn from(decision: Decision) -> Resolution {
        match decision {
            Decision::Local => Resolution::Local,
            Decision::Remote => Resolution::Remote,
            Decision::Merge(row) => Resolution::Merge(from_core(&row)),
        }
    }
}

type ResolverFn = dyn Fn(Conflict<'_>) -> Result<Resolution, Error>;

struct AppResolver {
    resolve: Box<ResolverFn>,
    db: Rc<Sqlite>,
}

impl Resolver for AppResolver {
    fn resolve<'a>(
        &'a self,
        remote: &'a Event,
        local: Option<&'a Value>,
    ) -> HostFuture<'a, Decision> {
        let change = Change::from_event(remote, &self.db.key_config(&remote.collection));
        let local = local.map(from_core);
        let resolution = (self.resolve)(Conflict {
            remote: &change,
            local: local.as_ref(),
        });
        Box::pin(async move {
            Ok(match resolution.map_err(|error| HostError(error.0))? {
                Resolution::Local => Decision::Local,
                Resolution::Remote => Decision::Remote,
                Resolution::Merge(row) => Decision::Merge(to_core(&row)),
            })
        })
    }
}

struct Reports {
    events: broadcast::Sender<SyncEvent>,
    pull: RefCell<PullStates>,
    db: Rc<Sqlite>,
}

impl Reports {
    fn send(&self, event: SyncEvent) {
        // No subscriber is fine.
        let _ = self.events.send(event);
    }
}

impl Observer for Reports {
    fn sync_error(&self, error: &HostError) {
        self.send(SyncEvent::Error(error.0.clone()));
    }

    fn sync_success(&self) {
        self.send(SyncEvent::Synced);
    }

    fn push_rejected(&self, event: &Event, error: &HostError) {
        self.send(SyncEvent::PushRejected {
            event_id: event.event_id.clone().unwrap_or_default(),
            collection: event.collection.clone(),
            error: error.0.clone(),
        });
    }

    fn outbox_changed(&self) {
        self.send(SyncEvent::OutboxChanged);
    }

    fn pull_state(&self, collection: &str, event: &PullEvent) {
        let state = {
            let mut states = self.pull.borrow_mut();
            if !states.apply(collection, event) {
                return;
            }
            states.get(collection).cloned().unwrap_or_default()
        };
        self.send(SyncEvent::PullState {
            collection: collection.into(),
            state,
        });
    }

    fn remote_committed(&self, events: &[Event]) {
        let changes = events
            .iter()
            .map(|event| Change::from_event(event, &self.db.key_config(&event.collection)))
            .collect();
        self.send(SyncEvent::RemoteChanges(changes));
    }
}

/// Configures and opens a [`Client`].
#[derive(Default)]
pub struct ClientBuilder {
    path: Option<PathBuf>,
    keys: Vec<KeyConfig>,
    transport: Option<Rc<dyn Transport>>,
    #[cfg(feature = "durable-object")]
    durable_object: Option<crate::DurableObject>,
    revisioned: bool,
    resolver: Option<Box<ResolverFn>>,
}

impl ClientBuilder {
    /// Keep the database in this file (default: in memory).
    pub fn path(mut self, path: impl Into<PathBuf>) -> ClientBuilder {
        self.path = Some(path.into());
        self
    }

    /// Sync the collection of `T`.
    pub fn collection<T: Collection>(self) -> ClientBuilder {
        self.dynamic_collection(T::NAME, T::primary_key())
    }

    /// Sync a collection known only at run time, with its primary key.
    pub fn dynamic_collection(
        mut self,
        name: impl Into<String>,
        primary_key: PrimaryKey,
    ) -> ClientBuilder {
        self.keys.push(KeyConfig::new(name, primary_key));
        self
    }

    /// Sync every collection through `transport`. Without one, the client is local only.
    pub fn transport(mut self, transport: impl Transport + 'static) -> ClientBuilder {
        self.transport = Some(Rc::new(transport));
        self
    }

    /// Sync every collection with a Durable Object (`@ez-kits/sync-durable-object/server`),
    /// with revisions on.
    #[cfg(feature = "durable-object")]
    pub fn durable_object(mut self, durable_object: crate::DurableObject) -> ClientBuilder {
        self.durable_object = Some(durable_object);
        self.revisioned = true;
        self
    }

    /// Whether the transport keeps record revisions (ADR-20), as the Durable Object one does.
    pub fn revisioned(mut self, revisioned: bool) -> ClientBuilder {
        self.revisioned = revisioned;
        self
    }

    /// Decide remote changes to records with local writes not yet pushed. Without one, local
    /// writes win. An error fails the pulled batch, which is pulled again later.
    pub fn resolver(
        mut self,
        resolve: impl Fn(Conflict<'_>) -> Result<Resolution, Error> + 'static,
    ) -> ClientBuilder {
        self.resolver = Some(Box::new(resolve));
        self
    }

    /// The transport: a Durable Object's, or the one given.
    fn take_transport(&mut self) -> Option<Rc<dyn Transport>> {
        #[cfg(feature = "durable-object")]
        if let Some(durable_object) = self.durable_object.take() {
            return Some(Rc::new(crate::durable_object::DurableObjectTransport::new(
                durable_object,
                self.keys.clone(),
            )));
        }
        self.transport.take()
    }

    /// Open the database, create the tables when missing, and return the client, not syncing
    /// yet ([`Client::start`]).
    pub async fn build(mut self) -> Result<Client, Error> {
        let transport = self.take_transport();
        for keys in &self.keys {
            keys.fields()?;
        }
        let conn = match &self.path {
            Some(path) => rusqlite::Connection::open(path)?,
            None => rusqlite::Connection::open_in_memory()?,
        };
        conn.execute_batch(ROWS_SCHEMA)?;
        let collections: Vec<String> = self
            .keys
            .iter()
            .map(|keys| keys.collection.clone())
            .collect();
        let db = Rc::new(Sqlite::new(conn, self.keys.clone()));
        let (events, _) = broadcast::channel(256);
        let reports = Rc::new(Reports {
            events: events.clone(),
            pull: RefCell::new(PullStates::new(collections.clone())),
            db: db.clone(),
        });
        let synced = transport.is_some();
        let channels = transport
            .map(|transport| ChannelConfig {
                name: "global".into(),
                collections: collections.clone(),
                revisioned: match self.revisioned {
                    true => collections.clone(),
                    false => Vec::new(),
                },
                transport,
            })
            .into_iter()
            .collect();
        let engine = Engine::new(EngineConfig {
            host: Rc::new(TokioHost(db.clone())),
            db: Rc::new(Db(db.clone())),
            dialect: Dialect::Sqlite,
            observer: reports.clone(),
            resolver: self.resolver.map(|resolve| {
                Rc::new(AppResolver {
                    resolve,
                    db: db.clone(),
                }) as Rc<dyn Resolver>
            }),
            keys: self.keys,
            channels,
        });
        engine.initialize().await?;
        // What an earlier run pulled can be shown before the first pull of this one.
        if synced {
            let mut pulled = Vec::new();
            for collection in &collections {
                let (store, sql) = (engine.store(), Db(db.clone()));
                if store.checkpoint(&sql, collection).await?.is_some() {
                    pulled.push(collection.as_str());
                }
            }
            reports.pull.borrow_mut().mark_checkpointed(&pulled);
        }
        Ok(Client {
            inner: Rc::new(Inner {
                db,
                engine,
                events,
                reports,
                collections,
                synced,
                running: Cell::new(false),
            }),
        })
    }
}

struct Inner {
    db: Rc<Sqlite>,
    engine: Engine,
    events: broadcast::Sender<SyncEvent>,
    reports: Rc<Reports>,
    collections: Vec<String>,
    synced: bool,
    running: Cell<bool>,
}

/// A local-first database of synced collections. Clones share it.
#[derive(Clone)]
pub struct Client {
    inner: Rc<Inner>,
}

impl Client {
    /// Configure a client.
    pub fn builder() -> ClientBuilder {
        ClientBuilder::default()
    }

    /// Start syncing: push the outbox and pull. Does nothing without a transport.
    pub fn start(&self) {
        if self.inner.synced && !self.inner.running.get() {
            self.inner.running.set(true);
            self.inner.engine.start(0);
        }
    }

    /// Stop syncing, as when the app goes to the background: no more pushes, retries or
    /// pulls. Local writes still commit and wait in the outbox. [`Client::resume`] picks up
    /// where it stopped.
    pub fn pause(&self) {
        if self.inner.running.replace(false) {
            self.inner.engine.stop(0);
        }
    }

    /// Sync again after [`Client::pause`].
    pub fn resume(&self) {
        self.start();
    }

    /// Whether the client is syncing.
    pub fn is_running(&self) -> bool {
        self.inner.running.get()
    }

    /// What the client does and sees from now on: local and pulled changes, errors, refused
    /// writes, pull progress. A slow receiver misses events past 256 (`RecvError::Lagged`).
    pub fn subscribe(&self) -> broadcast::Receiver<SyncEvent> {
        self.inner.events.subscribe()
    }

    /// A collection's pull state.
    pub fn pull_state(&self, collection: &str) -> Option<CollectionPullState> {
        self.inner.reports.pull.borrow().get(collection).cloned()
    }

    /// Insert a new row.
    pub async fn insert<T: Collection>(&self, row: &T) -> Result<Change, Error> {
        let data = to_core(&serde_json::to_value(row)?);
        self.write(T::NAME, Op::Create(data)).await
    }

    /// Write a row's fields over the stored row (all of them for a whole row).
    pub async fn update<T: Collection>(&self, row: &T) -> Result<Change, Error> {
        let data = to_core(&serde_json::to_value(row)?);
        self.write(T::NAME, Op::Update(data)).await
    }

    /// Delete a row by the key fields of `row`.
    pub async fn delete<T: Collection>(&self, row: &T) -> Result<Change, Error> {
        let data = to_core(&serde_json::to_value(row)?);
        let keys = self.inner.db.key_config(T::NAME);
        let key = data
            .as_object()
            .map(|row| keys.key_of(row))
            .transpose()?
            .flatten()
            .unwrap_or_default();
        self.write(T::NAME, Op::Delete(key)).await
    }

    /// The row with this key: the key value, or for a composite key an object of its fields.
    pub fn get<T: Collection>(&self, key: impl Serialize) -> Result<Option<T>, Error> {
        let key = to_core(&serde_json::to_value(key)?);
        self.row(T::NAME, &key)?
            .map(|row| serde_json::from_value(row).map_err(Error::from))
            .transpose()
    }

    /// Every row of `T`'s collection, in record id order.
    pub fn all<T: Collection>(&self) -> Result<Vec<T>, Error> {
        self.rows(T::NAME)?
            .into_iter()
            .map(|row| serde_json::from_value(row).map_err(Error::from))
            .collect()
    }

    /// A row of a collection by key, untyped.
    pub fn row(&self, collection: &str, key: &Value) -> Result<Option<serde_json::Value>, Error> {
        let record_id = self.inner.db.key_config(collection).record_id(Some(key))?;
        Ok(self
            .inner
            .db
            .row(collection, &record_id)?
            .as_ref()
            .map(from_core))
    }

    /// Every row of a collection, untyped, in record id order.
    pub fn rows(&self, collection: &str) -> Result<Vec<serde_json::Value>, Error> {
        Ok(self
            .inner
            .db
            .rows(collection)?
            .iter()
            .map(from_core)
            .collect())
    }

    /// Commit a local write, untyped: the row change and its outbox event in one transaction,
    /// then push it.
    pub async fn write(&self, collection: &str, op: Op) -> Result<Change, Error> {
        let change = self
            .write_as(random_id(&self.inner.db), collection, op)
            .await?;
        self.inner.engine.notify_outbox_changed(&[collection]);
        Ok(change)
    }

    /// Commit several local writes, untyped, in one transaction: all of them, or none when one
    /// fails. Then push them in this order.
    pub async fn write_all(&self, writes: Vec<(String, Op)>) -> Result<Vec<Change>, Error> {
        let writes = writes
            .into_iter()
            .map(|(collection, op)| (random_id(&self.inner.db), collection, op))
            .collect();
        let changes = self.commit(writes).await?;
        let mut collections: Vec<&str> = changes
            .iter()
            .map(|change| change.collection.as_str())
            .collect();
        collections.sort_unstable();
        collections.dedup();
        self.inner.engine.notify_outbox_changed(&collections);
        Ok(changes)
    }

    /// [`Client::write`] with a chosen outbox event id, and not pushed until
    /// [`Client::push_now`]: for the conformance suite.
    #[doc(hidden)]
    pub async fn write_as(
        &self,
        event_id: String,
        collection: &str,
        op: Op,
    ) -> Result<Change, Error> {
        let changes = self.commit(vec![(event_id, collection.into(), op)]).await?;
        Ok(changes.into_iter().next().expect("one change per write"))
    }

    /// Commits writes, each with its outbox event id, in one transaction.
    async fn commit(&self, writes: Vec<(String, String, Op)>) -> Result<Vec<Change>, Error> {
        if writes.is_empty() {
            return Ok(Vec::new());
        }
        let mut events = Vec::with_capacity(writes.len());
        let mut stored = Vec::with_capacity(writes.len());
        let mut changes = Vec::with_capacity(writes.len());
        for (id, collection, op) in writes {
            if !self.inner.collections.contains(&collection) {
                return Err(Error(format!(
                    "ez_sync: \"{collection}\" is not a collection of this client"
                )));
            }
            let keys = self.inner.db.key_config(&collection);
            let key = match &op {
                Op::Delete(key) => Some(key.clone()),
                Op::Create(data) | Op::Update(data) => match data.as_object() {
                    Some(row) => keys.key_of(row)?,
                    None => return Err(Error("ez_sync: a write's data must be an object".into())),
                },
            };
            let record_id = keys.record_id(key.as_ref())?;
            let event = Event::new(collection.as_str(), op.clone()).with_event_id(id.as_str());
            changes.push(Change::from_event(&event, &keys));
            events.push(event);
            stored.push(StoredEvent {
                id,
                collection,
                record_id,
                op,
                created_at: now() as i64,
            });
        }
        let store = &self.inner.engine.store();
        let body: TxBody<'_> = Box::new(|tx| {
            let events = events.clone();
            let stored = stored.clone();
            Box::pin(async move {
                for event in &events {
                    tx.apply(event).await?;
                }
                store.append_events(tx.sql(), &stored).await
            })
        });
        let db = Db(self.inner.db.clone());
        db.transaction(body).await?;
        self.inner
            .reports
            .send(SyncEvent::LocalChanges(changes.clone()));
        Ok(changes)
    }

    /// Outbox events not yet acknowledged by the server, parked ones included.
    pub async fn pending_count(&self) -> Result<usize, Error> {
        let store = self.inner.engine.store();
        Ok(store.pending_keys(&Db(self.inner.db.clone())).await?.len())
    }

    /// The ids of writes parked after the server refused them.
    pub fn parked(&self) -> Vec<String> {
        self.inner.engine.parked_ids()
    }

    /// Push the outbox now, such as when the network comes back. Writes push by themselves.
    pub fn push_now(&self) {
        let collections: Vec<&str> = self.inner.collections.iter().map(String::as_str).collect();
        self.inner.engine.notify_outbox_changed(&collections);
    }

    /// Push parked writes again now.
    pub fn retry_rejected(&self) {
        self.inner.engine.retry_rejected();
    }

    /// Drop a parked write from the outbox; the server's state of its record wins.
    pub async fn discard(&self, event_id: &str) -> Result<(), Error> {
        Ok(self.inner.engine.discard(event_id).await?)
    }

    /// The outbox's event ids in commit order, parked ones included.
    pub async fn pending_ids(&self) -> Result<Vec<String>, Error> {
        let store = self.inner.engine.store();
        Ok(store
            .pending_events(&Db(self.inner.db.clone()), Scope::All)
            .await?
            .into_iter()
            .map(|event| event.id)
            .collect())
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        if self.running.get() {
            self.engine.stop(0);
        }
    }
}
