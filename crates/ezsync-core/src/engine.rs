//! The sync engine: local writes with their outbox events, pushes, pulls and conflicts.

use std::collections::{BTreeMap, HashMap};

use ezsync_protocol::{
    Change, Checkpoints, ConflictRecord, EventType, PullRequest, PushEvent, PushFailure, PushReply,
    PushRequest, Row,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::sql::ident;
use crate::store::{Store, CLIENT_ID_KEY};
use crate::{
    Error, Executor, Host, LocalWins, QueryResult, Resolution, Resolver, Result, Transaction,
    Transport,
};

/// A collection as the app describes it at runtime. Typed layers (TypeScript generics, a Rust
/// trait, later Swift `Codable` and Kotlin `@Serializable`) build this for the app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionConfig {
    /// The collection's name, which is also its table's name.
    pub name: String,
    pub primary_key: String,
    /// The columns synced, primary key included.
    pub columns: Vec<String>,
}

/// One local write, as the app requests it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Mutation {
    /// Insert the whole row (or replace it).
    Create {
        data: Row,
    },
    /// Change some fields of the row with this key.
    Update {
        id: Value,
        data: Row,
    },
    Delete {
        id: Value,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PushOutcome {
    /// Events the server accepted and the outbox let go of.
    pub pushed: usize,
    /// Records the server held at another revision; resolved locally, to be pushed again.
    pub conflicts: usize,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncReport {
    pub pulled: usize,
    pub pushed: usize,
    pub conflicts: usize,
}

/// Runs `$body` in one transaction: commits on `Ok`, rolls back on `Err`.
macro_rules! in_tx {
    ($self:ident, $tx:ident => $body:block) => {{
        let mut $tx = $self.executor.begin().await?;
        let result: Result<_> = async { $body }.await;
        match result {
            Ok(value) => {
                $tx.commit().await?;
                Ok(value)
            }
            Err(error) => {
                let _ = $tx.rollback().await;
                Err(error)
            }
        }
    }};
}

pub struct Engine<E, T, H, R = LocalWins> {
    executor: E,
    transport: T,
    host: H,
    resolver: R,
    store: Store,
    collections: BTreeMap<String, CollectionConfig>,
}

impl<E: Executor, T: Transport, H: Host> Engine<E, T, H, LocalWins> {
    pub fn new(executor: E, transport: T, host: H, collections: Vec<CollectionConfig>) -> Self {
        Self::with_resolver(executor, transport, host, collections, LocalWins)
    }
}

impl<E: Executor, T: Transport, H: Host, R: Resolver> Engine<E, T, H, R> {
    pub fn with_resolver(
        executor: E,
        transport: T,
        host: H,
        collections: Vec<CollectionConfig>,
        resolver: R,
    ) -> Self {
        let store = Store::new(executor.dialect());
        let collections = collections
            .into_iter()
            .map(|c| (c.name.clone(), c))
            .collect();
        Engine {
            executor,
            transport,
            host,
            resolver,
            store,
            collections,
        }
    }

    /// Create the `ez_sync_*` tables when missing (ADR-4). Idempotent.
    pub async fn initialize(&self) -> Result<()> {
        in_tx!(self, tx => { self.store.initialize(&mut tx).await })
    }

    /// Apply local writes and append their outbox events, all in one transaction (ADR-3).
    pub async fn write(&self, mutations: Vec<(String, Mutation)>) -> Result<()> {
        in_tx!(self, tx => {
            let now = self.host.now_ms();
            for (collection, mutation) in &mutations {
                let config = self.collection(collection)?;
                let (kind, record_id, data) = match mutation {
                    Mutation::Create { data } => {
                        let id = data.get(&config.primary_key).ok_or_else(|| {
                            Error::Invalid(format!("{collection} row without {}", config.primary_key))
                        })?;
                        self.upsert_row(&mut tx, config, data).await?;
                        (EventType::Create, record_id(id), Some(data))
                    }
                    Mutation::Update { id, data } => {
                        self.update_row(&mut tx, config, id, data).await?;
                        (EventType::Update, record_id(id), Some(data))
                    }
                    Mutation::Delete { id } => {
                        self.delete_row(&mut tx, config, id).await?;
                        (EventType::Delete, record_id(id), None)
                    }
                };
                let event_id = self.host.random_id();
                self.store.append_event(&mut tx, &event_id, kind, collection, data, &record_id, now).await?;
            }
            Ok(())
        })
    }

    /// Run a read-only query on the local database, rows keyed by column.
    pub async fn query(&self, sql: &str, params: &[Value]) -> Result<Vec<Row>> {
        let result: QueryResult = in_tx!(self, tx => { tx.exec(sql, params).await })?;
        Ok(result
            .rows
            .into_iter()
            .map(|row| result.columns.iter().cloned().zip(row).collect())
            .collect())
    }

    pub async fn pending_count(&self) -> Result<u64> {
        in_tx!(self, tx => { self.store.count_pending(&mut tx).await })
    }

    /// Pull, then push; a push that meets newer server revisions is resolved and sent again.
    pub async fn sync(&self) -> Result<SyncReport> {
        let pulled = self.pull().await?;
        let mut report = SyncReport {
            pulled,
            ..Default::default()
        };
        for _ in 0..3 {
            let outcome = self.push().await?;
            report.pushed += outcome.pushed;
            report.conflicts += outcome.conflicts;
            if outcome.conflicts == 0 {
                break;
            }
        }
        Ok(report)
    }

    /// Push the outbox in commit order. Events are acknowledged, and leave the outbox, only
    /// after the server accepted them (ADR-9).
    pub async fn push(&self) -> Result<PushOutcome> {
        // Number each record's pending events from its stored revision (ADR-20).
        let (client_id, events, keys) = in_tx!(self, tx => {
            let client_id = self.client_id(&mut tx).await?;
            let pending = self.store.pending_events(&mut tx).await?;
            let mut next_rev: HashMap<(String, String), u64> = HashMap::new();
            let mut events = Vec::with_capacity(pending.len());
            let mut keys = HashMap::new();
            for event in pending {
                let key = (event.collection.clone(), event.record_id.clone());
                let rev = match next_rev.get(&key) {
                    Some(rev) => rev + 1,
                    None => self.store.get_revision(&mut tx, &key.0, &key.1).await? + 1,
                };
                next_rev.insert(key.clone(), rev);
                keys.insert(event.id.clone(), key);
                events.push(PushEvent {
                    event_id: event.id,
                    collection: event.collection,
                    kind: event.kind,
                    id: event.record_id,
                    data: event.data,
                    rev,
                });
            }
            Ok((client_id, events, keys))
        })?;
        if events.is_empty() {
            return Ok(PushOutcome::default());
        }

        let request = PushRequest {
            request_id: self.host.random_id(),
            client_id: Some(client_id),
            events,
        };
        match self.transport.push(request.clone()).await? {
            PushReply::Applied { applied, .. } => {
                let pushed = applied.len();
                in_tx!(self, tx => {
                    for event in &applied {
                        let Some((collection, record_id)) = keys.get(&event.event_id) else { continue };
                        self.store.delete_event(&mut tx, &event.event_id).await?;
                        self.store.upsert_revision(&mut tx, collection, record_id, event.rev).await?;
                    }
                    Ok(())
                })?;
                Ok(PushOutcome {
                    pushed,
                    conflicts: 0,
                })
            }
            PushReply::Failed {
                reason: PushFailure::Conflict { records },
                ..
            } => {
                let conflicts = records.len();
                in_tx!(self, tx => {
                    for record in records {
                        self.apply_remote(&mut tx, conflict_change(record), true).await?;
                    }
                    Ok(())
                })?;
                Ok(PushOutcome {
                    pushed: 0,
                    conflicts,
                })
            }
            PushReply::Failed {
                reason: PushFailure::Rejected { index, code },
                ..
            } => {
                let event_id = request
                    .events
                    .get(index)
                    .map(|e| e.event_id.clone())
                    .unwrap_or_default();
                Err(Error::Rejected { event_id, code })
            }
            PushReply::Failed {
                reason: PushFailure::Unauthenticated,
                ..
            } => Err(Error::Unauthenticated),
        }
    }

    /// Pull every page after the stored checkpoints. Each page commits together with its
    /// checkpoint, so an interrupted pull resumes without skipping changes (ADR-11).
    pub async fn pull(&self) -> Result<usize> {
        let mut pulled = 0;
        loop {
            let checkpoints = in_tx!(self, tx => {
                let mut checkpoints = Checkpoints::new();
                for name in self.collections.keys() {
                    let stored = self.store.get_checkpoint(&mut tx, name).await?;
                    checkpoints.insert(name.clone(), stored.and_then(|v| v.parse().ok()));
                }
                Ok(checkpoints)
            })?;
            let page = self
                .transport
                .pull(PullRequest {
                    checkpoints,
                    limit: Some(500),
                })
                .await?;
            pulled += page.changes.len();
            in_tx!(self, tx => {
                for change in page.changes.iter().cloned() {
                    self.apply_remote(&mut tx, change, false).await?;
                }
                for (collection, seq) in &page.checkpoints {
                    self.store.save_checkpoint(&mut tx, collection, &seq.to_string()).await?;
                }
                Ok(())
            })?;
            if !page.has_more {
                return Ok(pulled);
            }
        }
    }

    /// Apply a remote change unless the record's revision says it is stale, the device's own
    /// echo, or a conflict for the resolver (ADR-12, ADR-20).
    async fn apply_remote(
        &self,
        tx: &mut E::Tx,
        change: Change,
        from_push_conflict: bool,
    ) -> Result<()> {
        let Ok(config) = self.collection(&change.collection) else {
            return Ok(());
        };
        let stored = self
            .store
            .get_revision(tx, &change.collection, &change.id)
            .await?;
        if change.rev <= stored {
            return Ok(()); // Already applied, or older than what we have.
        }
        let pending = self
            .store
            .count_pending_for(tx, &change.collection, &change.id)
            .await?;
        if pending == 0 {
            self.apply_change_row(tx, config, &change).await?;
            return self
                .store
                .upsert_revision(tx, &change.collection, &change.id, change.rev)
                .await;
        }
        if !from_push_conflict && change.rev <= stored + pending {
            // Within our pending writes' numbers: most likely the echo of our own push.
            // Its acknowledgement will raise the stored revision.
            return Ok(());
        }
        let local = self.get_row(tx, config, &change.id).await?;
        match self.resolver.resolve(&change, local.as_ref()) {
            Resolution::Local => {
                // Apply the remote row, then replay the pending writes over it, so fields only
                // the other device changed are kept (ADR-20). They stay pending and are
                // numbered after the remote revision.
                self.apply_change_row(tx, config, &change).await?;
                let id = Value::String(change.id.clone());
                for (kind, data) in self
                    .store
                    .record_events(tx, &change.collection, &change.id)
                    .await?
                {
                    match (kind, data) {
                        (EventType::Create, Some(data)) => {
                            self.upsert_row(tx, config, &data).await?
                        }
                        (EventType::Update, Some(data)) => {
                            self.update_row(tx, config, &id, &data).await?
                        }
                        _ => self.delete_row(tx, config, &id).await?,
                    }
                }
            }
            Resolution::Remote => {
                self.apply_change_row(tx, config, &change).await?;
                self.store
                    .delete_record_events(tx, &change.collection, &change.id)
                    .await?;
            }
        }
        self.store
            .upsert_revision(tx, &change.collection, &change.id, change.rev)
            .await
    }

    fn collection(&self, name: &str) -> Result<&CollectionConfig> {
        self.collections
            .get(name)
            .ok_or_else(|| Error::UnknownCollection(name.into()))
    }

    async fn client_id(&self, tx: &mut E::Tx) -> Result<String> {
        if let Some(id) = self.store.get_checkpoint(tx, CLIENT_ID_KEY).await? {
            return Ok(id);
        }
        let id = self.host.random_id();
        self.store.save_checkpoint(tx, CLIENT_ID_KEY, &id).await?;
        Ok(id)
    }

    async fn apply_change_row(
        &self,
        tx: &mut E::Tx,
        config: &CollectionConfig,
        change: &Change,
    ) -> Result<()> {
        match (&change.deleted, &change.data) {
            (false, Some(data)) => {
                let mut row = data.clone();
                row.entry(config.primary_key.clone())
                    .or_insert_with(|| Value::String(change.id.clone()));
                self.upsert_row(tx, config, &row).await
            }
            _ => {
                self.delete_row(tx, config, &Value::String(change.id.clone()))
                    .await
            }
        }
    }

    async fn upsert_row(&self, tx: &mut E::Tx, config: &CollectionConfig, row: &Row) -> Result<()> {
        let d = self.store.dialect;
        let columns: Vec<&String> = config
            .columns
            .iter()
            .filter(|c| row.contains_key(*c))
            .collect();
        let updates: Vec<String> = columns
            .iter()
            .filter(|c| **c != &config.primary_key)
            .map(|c| format!("{0} = excluded.{0}", ident(c)))
            .collect();
        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({}) ON CONFLICT ({}) DO {}",
            ident(&config.name),
            columns
                .iter()
                .map(|c| ident(c))
                .collect::<Vec<_>>()
                .join(", "),
            d.params(1, columns.len()),
            ident(&config.primary_key),
            if updates.is_empty() {
                "NOTHING".into()
            } else {
                format!("UPDATE SET {}", updates.join(", "))
            }
        );
        let params: Vec<Value> = columns.iter().map(|c| row[*c].clone()).collect();
        tx.exec(&sql, &params).await.map(drop)
    }

    async fn update_row(
        &self,
        tx: &mut E::Tx,
        config: &CollectionConfig,
        id: &Value,
        data: &Row,
    ) -> Result<()> {
        let d = self.store.dialect;
        let columns: Vec<&String> = config
            .columns
            .iter()
            .filter(|c| **c != config.primary_key && data.contains_key(*c))
            .collect();
        if columns.is_empty() {
            return Ok(());
        }
        let sets: Vec<String> = columns
            .iter()
            .enumerate()
            .map(|(i, c)| format!("{} = {}", ident(c), d.param(i + 1)))
            .collect();
        let sql = format!(
            "UPDATE {} SET {} WHERE {} = {}",
            ident(&config.name),
            sets.join(", "),
            ident(&config.primary_key),
            d.param(columns.len() + 1)
        );
        let mut params: Vec<Value> = columns.iter().map(|c| data[*c].clone()).collect();
        params.push(id.clone());
        tx.exec(&sql, &params).await.map(drop)
    }

    async fn delete_row(
        &self,
        tx: &mut E::Tx,
        config: &CollectionConfig,
        id: &Value,
    ) -> Result<()> {
        let sql = format!(
            "DELETE FROM {} WHERE {} = {}",
            ident(&config.name),
            ident(&config.primary_key),
            self.store.dialect.param(1)
        );
        tx.exec(&sql, &[id.clone()]).await.map(drop)
    }

    async fn get_row(
        &self,
        tx: &mut E::Tx,
        config: &CollectionConfig,
        id: &str,
    ) -> Result<Option<Row>> {
        let sql = format!(
            "SELECT * FROM {} WHERE {} = {}",
            ident(&config.name),
            ident(&config.primary_key),
            self.store.dialect.param(1)
        );
        let result = tx.exec(&sql, &[Value::String(id.into())]).await?;
        Ok(result
            .rows
            .into_iter()
            .next()
            .map(|row| result.columns.iter().cloned().zip(row).collect()))
    }
}

/// The record id as `recordIdOf` in `client-core` builds it: the key as a string.
fn record_id(key: &Value) -> String {
    match key {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn conflict_change(record: ConflictRecord) -> Change {
    Change {
        collection: record.collection,
        id: record.id,
        seq: 0,
        rev: record.rev,
        deleted: record.deleted,
        data: record.data,
    }
}
