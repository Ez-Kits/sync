//! The client on its own thread, and the handle other threads call it through.

use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use ezsync::core::KeyConfig;
use ezsync::{to_core, Client, DurableObject};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{mpsc, oneshot};
use tokio::task::LocalSet;

use crate::adapter::AdapterTransport;
use crate::database::{AppDatabase, DatabaseAdapter};
use crate::types::{
    Change, CollectionConfig, Conflict, ConflictResolver, EngineConfig, EngineEvent, EventListener,
    PullState, QueryRows, Resolution, Server, SyncError, Write,
};

type LocalFuture = Pin<Box<dyn Future<Output = ()>>>;

enum Message {
    /// Run this on the client's thread.
    Call(Box<dyn FnOnce(Client) -> LocalFuture + Send>),
    /// Stop, and answer once the database is closed.
    Close(oneshot::Sender<()>),
}

/// The database files open in this process. Two clients on one file would push its outbox twice.
static OPEN_FILES: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

fn open_files() -> MutexGuard<'static, Option<HashSet<PathBuf>>> {
    OPEN_FILES.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Claims a database file until dropped.
struct FileClaim(PathBuf);

impl FileClaim {
    fn new(path: &str) -> Result<FileClaim, SyncError> {
        let path = Path::new(path);
        let folder = path.parent().filter(|folder| *folder != Path::new(""));
        let folder = folder.unwrap_or(Path::new(".")).canonicalize();
        // An unusable folder is reported by SQLite, on open.
        let path = folder.map_or(path.into(), |folder| {
            folder.join(path.file_name().unwrap_or_default())
        });
        if !open_files().get_or_insert_default().insert(path.clone()) {
            return Err(SyncError::new(format!(
                "ez_sync: {} is already open. Keep one client per database, and close it before opening another",
                path.display()
            )));
        }
        Ok(FileClaim(path))
    }
}

impl Drop for FileClaim {
    fn drop(&mut self) {
        if let Some(files) = open_files().as_mut() {
            files.remove(&self.0);
        }
    }
}

/// A client on a thread of its own. The thread ends on [`Engine::shutdown`], or once the last
/// handle is gone.
#[derive(Debug, uniffi::Object)]
pub struct Engine {
    messages: mpsc::UnboundedSender<Message>,
    collections: Vec<CollectionConfig>,
}

/// Open the database and return its engine, not syncing yet ([`Engine::start`]). With `database`,
/// everything is kept in the app's own.
#[uniffi::export]
pub async fn open_engine(
    config: EngineConfig,
    listener: Arc<dyn EventListener>,
    resolver: Option<Arc<dyn ConflictResolver>>,
    servers: Vec<Server>,
    database: Option<Arc<dyn DatabaseAdapter>>,
) -> Result<Arc<Engine>, SyncError> {
    let claim = config.path.as_deref().map(FileClaim::new).transpose()?;
    let collections = config.collections.clone();
    let (messages, mut inbox) = mpsc::unbounded_channel();
    let (ready, opened) = oneshot::channel();
    std::thread::Builder::new()
        .name("ezsync".into())
        .spawn(move || {
            let ended = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map(|runtime| {
                    // Dropping the tasks with the set closes the database.
                    LocalSet::new().block_on(&runtime, async {
                        match build(config, resolver, servers, database).await {
                            Ok(client) => {
                                Ended::Closed(serve(client, listener, &mut inbox, ready).await)
                            }
                            Err(error) => Ended::Unopened(ready, error),
                        }
                    })
                });
            // Answer last, so the file can be opened again by then. Dropping the inbox answers
            // everyone else who closed the client.
            drop(claim);
            drop(inbox);
            match ended {
                Ok(Ended::Closed(Some(done))) => drop(done.send(())),
                Ok(Ended::Unopened(ready, error)) => drop(ready.send(Err(error))),
                // `ready` is gone too: `open_engine` reports it.
                Ok(Ended::Closed(None)) | Err(_) => {}
            }
        })
        .map_err(SyncError::new)?;
    opened.await.map_err(|_| closed())??;
    Ok(Arc::new(Engine {
        messages,
        collections,
    }))
}

fn closed() -> SyncError {
    SyncError::new("ez_sync: the client is closed")
}

/// The browser client takes the route's `https://` address; the same one works here.
fn socket_url(url: &str) -> String {
    match url.split_once("://") {
        Some(("https", rest)) => format!("wss://{rest}"),
        Some(("http", rest)) => format!("ws://{rest}"),
        _ => url.into(),
    }
}

async fn build(
    config: EngineConfig,
    resolver: Option<Arc<dyn ConflictResolver>>,
    servers: Vec<Server>,
    database: Option<Arc<dyn DatabaseAdapter>>,
) -> Result<Client, SyncError> {
    let mut builder = Client::builder().migrations(config.migrations);
    if let Some(adapter) = database {
        builder = builder.database(AppDatabase(adapter));
    }
    if let Some(path) = config.path {
        builder = builder.path(path);
    }
    for collection in &config.collections {
        builder = builder.dynamic_collection(collection.name.as_str(), collection.primary_key());
        if let Some(table) = &collection.table {
            builder = builder.table(collection.name.as_str(), table);
        }
    }
    let claimed: Vec<&String> = servers
        .iter()
        .filter_map(|server| match server {
            Server::DurableObject { collections, .. } | Server::Custom { collections, .. } => {
                collections.as_ref()
            }
        })
        .flatten()
        .collect();
    let keys = config.collections.iter();
    let rest: Vec<String> = keys
        .map(|collection| collection.name.clone())
        .filter(|name| !claimed.contains(&name))
        .collect();
    let mut rest = Some(rest);
    let mut take = |collections: Option<Vec<String>>| {
        collections.or_else(|| rest.take()).ok_or_else(|| {
            SyncError::new(
                "ez_sync: only one server can go without a list of collections, for those that no other server syncs",
            )
        })
    };
    for server in servers {
        match server {
            Server::DurableObject {
                collections,
                url,
                tokens,
            } => {
                let server = DurableObject::with_async_token(socket_url(&url), move || {
                    let tokens = tokens.clone();
                    async move {
                        let token = tokens.token().await;
                        token.map_err(|error| ezsync::Error(error.to_string()))
                    }
                });
                builder = builder.durable_object_for(take(collections)?, server);
            }
            Server::Custom {
                collections,
                keeps_revisions,
                adapter,
            } => {
                let collections = take(collections)?;
                let keys = config
                    .collections
                    .iter()
                    .filter(|collection| collections.contains(&collection.name))
                    .map(|collection| {
                        KeyConfig::new(collection.name.as_str(), collection.primary_key())
                    })
                    .collect();
                let transport = AdapterTransport { adapter, keys };
                builder = builder.transport_for(collections, transport, keeps_revisions);
            }
        }
    }
    if let Some(resolver) = resolver {
        builder = builder.resolver(move |conflict| {
            let conflict = Conflict {
                remote: Change::from(conflict.remote),
                local: conflict.local.map(ToString::to_string),
            };
            match resolver.resolve(conflict) {
                Ok(Resolution::Local) => Ok(ezsync::Resolution::Local),
                Ok(Resolution::Remote) => Ok(ezsync::Resolution::Remote),
                Ok(Resolution::Merge { row }) => {
                    Ok(ezsync::Resolution::Merge(serde_json::from_str(&row)?))
                }
                Err(error) => Err(ezsync::Error(error.to_string())),
            }
        });
    }
    Ok(builder.build().await?)
}

/// How the thread's work ended.
enum Ended {
    /// The client never opened.
    Unopened(oneshot::Sender<Result<(), SyncError>>, SyncError),
    /// Closed, by a call that waits for the answer or by dropping the last handle.
    Closed(Option<oneshot::Sender<()>>),
}

/// Runs calls until told to close.
async fn serve(
    client: Client,
    listener: Arc<dyn EventListener>,
    inbox: &mut mpsc::UnboundedReceiver<Message>,
    ready: oneshot::Sender<Result<(), SyncError>>,
) -> Option<oneshot::Sender<()>> {
    let mut events = client.subscribe();
    tokio::task::spawn_local(async move {
        loop {
            match events.recv().await {
                Ok(event) => listener.on_event(event.into()),
                Err(RecvError::Lagged(_)) => listener.on_event(EngineEvent::Missed),
                Err(RecvError::Closed) => break,
            }
        }
    });
    let _ = ready.send(Ok(()));
    while let Some(message) = inbox.recv().await {
        match message {
            Message::Call(call) => drop(tokio::task::spawn_local(call(client.clone()))),
            Message::Close(done) => {
                client.pause();
                return Some(done);
            }
        }
    }
    client.pause();
    None
}

impl Engine {
    /// Run `call` on the client's thread. Calls start in the order they are made.
    async fn call<T, F>(
        &self,
        call: impl FnOnce(Client) -> F + Send + 'static,
    ) -> Result<T, SyncError>
    where
        T: Send + 'static,
        F: Future<Output = Result<T, ezsync::Error>> + 'static,
    {
        let (answer, result) = oneshot::channel();
        let call = move |client| -> LocalFuture {
            let call = call(client);
            Box::pin(async move { drop(answer.send(call.await)) })
        };
        self.messages
            .send(Message::Call(Box::new(call)))
            .map_err(|_| closed())?;
        Ok(result.await.map_err(|_| closed())??)
    }

    /// Run `command` on the client's thread without waiting; a closed engine ignores it.
    fn tell(&self, command: impl FnOnce(&Client) + Send + 'static) {
        let call = move |client: Client| -> LocalFuture {
            command(&client);
            Box::pin(std::future::ready(()))
        };
        let _ = self.messages.send(Message::Call(Box::new(call)));
    }
}

#[uniffi::export]
impl Engine {
    /// Start syncing, or go on after [`Engine::pause`].
    pub fn start(&self) {
        self.tell(Client::start);
    }

    /// Stop syncing. Writes are still saved, and pushed after the next [`Engine::start`].
    pub fn pause(&self) {
        self.tell(Client::pause);
    }

    /// Save local writes in one transaction, all or none, then push them.
    pub async fn write(&self, writes: Vec<Write>) -> Result<(), SyncError> {
        let writes = writes
            .into_iter()
            .map(|write| write.into_op(&self.collections))
            .collect::<Result<Vec<_>, _>>()?;
        self.call(|client| async move { client.write_all(writes).await.map(drop) })
            .await
    }

    /// The row with this key as JSON. The key is JSON too: a value, or an object of a composite
    /// key's fields.
    pub async fn get(&self, collection: String, key: String) -> Result<Option<String>, SyncError> {
        let key = to_core(&serde_json::from_str(&key)?);
        self.call(|client| async move {
            Ok(client
                .fetch_row(&collection, &key)
                .await?
                .map(|row| row.to_string()))
        })
        .await
    }

    /// Every row of a collection as a JSON array, in the order of their keys.
    pub async fn all(&self, collection: String) -> Result<String, SyncError> {
        self.call(|client| async move {
            Ok(serde_json::Value::Array(client.fetch_rows(&collection).await?).to_string())
        })
        .await
    }

    /// Run a `SELECT` on the app's tables: a JSON array of objects. `arguments` is a JSON array.
    pub async fn query(&self, sql: String, arguments: String) -> Result<String, SyncError> {
        let arguments: Vec<serde_json::Value> = serde_json::from_str(&arguments)?;
        self.call(|client| async move {
            let rows = client.query::<serde_json::Value>(&sql, &arguments)?;
            Ok(serde_json::Value::Array(rows).to_string())
        })
        .await
    }

    /// [`Engine::query`] with the columns by position, for query builders.
    pub async fn query_rows(&self, sql: String, arguments: String) -> Result<QueryRows, SyncError> {
        let arguments: Vec<serde_json::Value> = serde_json::from_str(&arguments)?;
        self.call(|client| async move {
            let found = client.query_rows(&sql, &arguments)?;
            let rows = found.rows.into_iter().map(serde_json::Value::Array);
            Ok(QueryRows {
                columns: found.columns,
                rows: serde_json::Value::Array(rows.collect()).to_string(),
            })
        })
        .await
    }

    /// A collection's pull state; none for a collection that does not sync.
    pub async fn pull_state(&self, collection: String) -> Result<Option<PullState>, SyncError> {
        self.call(|client| async move { Ok(client.pull_state(&collection).map(PullState::from)) })
            .await
    }

    /// How many writes the server has not taken yet, refused ones included.
    pub async fn pending_count(&self) -> Result<u64, SyncError> {
        self.call(|client| async move { Ok(client.pending_count().await? as u64) })
            .await
    }

    /// The ids of the writes the server refused.
    pub async fn rejected_ids(&self) -> Result<Vec<String>, SyncError> {
        self.call(|client| async move { Ok(client.parked()) }).await
    }

    /// Push refused writes again.
    pub fn retry_rejected(&self) {
        self.tell(Client::retry_rejected);
    }

    /// Drop a refused write, so that it is not pushed again. The local row keeps its value.
    pub async fn discard(&self, write_id: String) -> Result<(), SyncError> {
        self.call(|client| async move { client.discard(&write_id).await })
            .await
    }

    /// Push waiting writes now, such as when the network is back.
    pub fn push_now(&self) {
        self.tell(Client::push_now);
    }

    /// Stop syncing and close the database. Later calls fail; closing again does nothing.
    pub async fn shutdown(&self) {
        let (done, closed) = oneshot::channel();
        if self.messages.send(Message::Close(done)).is_ok() {
            let _ = closed.await;
        }
    }
}
