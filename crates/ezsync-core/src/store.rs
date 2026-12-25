//! The `ez_sync_*` tables: the outbox, applied event ids, pull checkpoints, skipped remote
//! events and record revisions, in the app's own database (ADR-3). The SQL is written by hand
//! for SQLite and Postgres, with the same tables the TypeScript adapters create, so a database
//! written by them opens unchanged.

use alloc::collections::BTreeSet;
use alloc::format;
use alloc::rc::Rc;
use alloc::string::String;
use alloc::vec::Vec;

use crate::event::{Event, Op};
use crate::host::{Dialect, Executor, HostError, Param, Row};
use crate::key::{coerce_record_id, RecordKey};
use crate::value::{Map, Value};
use crate::SCHEMA_VERSION;
use core::cell::Cell;

/// How long the id of an appended event is kept, counted from its `createdAt` to the newest
/// appended event's: far longer than a commit retry can take.
pub const APPLIED_EVENT_RETENTION_MS: i64 = 24 * 60 * 60 * 1000;

/// The most parameters one statement binds. SQLite in Cloudflare Durable Objects and D1
/// allows 100 (releases before 3.32 allow 999), so long lists go in several statements.
const MAX_PARAMS: usize = 100;

/// An outbox event as stored.
#[derive(Clone, Debug, PartialEq)]
pub struct StoredEvent {
    /// The event id.
    pub id: String,
    /// The collection.
    pub collection: String,
    /// The record id (see [`crate::KeyConfig::record_id`]).
    pub record_id: String,
    /// The write. A delete keeps the primary key as written.
    pub op: Op,
    /// When it was written, in milliseconds since the epoch.
    pub created_at: i64,
}

impl StoredEvent {
    /// The event a push sends: a delete carries its key and `deletedAt`.
    pub fn to_push_event(&self) -> Event {
        let mut event =
            Event::new(self.collection.clone(), self.op.clone()).with_event_id(self.id.clone());
        if self.op.is_delete() {
            event.deleted_at = Some(self.created_at as f64);
        }
        event
    }

    /// The record this event writes.
    pub fn record_key(&self) -> RecordKey {
        RecordKey::new(self.collection.clone(), self.record_id.clone())
    }
}

/// A pending event's id and collection, without its data.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingKey {
    /// The event id.
    pub id: String,
    /// The collection.
    pub collection: String,
}

/// What a read covers: every collection, one collection, or one record.
#[derive(Clone, Copy, Debug)]
pub enum Scope<'a> {
    /// Everything.
    All,
    /// One collection.
    Collection(&'a str),
    /// One record.
    Record(&'a RecordKey),
}

/// A stored skipped remote event (ADR-13).
#[derive(Clone, Debug, PartialEq)]
pub struct SkippedEvent {
    /// The record.
    pub key: RecordKey,
    /// The pulled event.
    pub event: Event,
}

/// Reads and writes the `ez_sync_*` tables through an [`Executor`]. Clones share their state.
#[derive(Clone, Debug)]
pub struct Store {
    dialect: Dialect,
    /// The newest event time applied ids were last pruned at.
    pruned_at: Rc<Cell<Option<i64>>>,
}

/// What a statement of [`Store::append_plan`] binds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AppendRows {
    /// For each of these events: id, type, collection, data (JSON text), record id, created
    /// at. A delete's data is `{"id": <primary key>}`.
    Events(core::ops::Range<usize>),
    /// For each of these events: id, created at.
    Applied(core::ops::Range<usize>),
    /// The one parameter: applied ids before this time go.
    Prune(i64),
}

/// How often [`Store::append_events`] prunes applied ids, in milliseconds of event time.
pub const APPLIED_EVENT_PRUNE_INTERVAL_MS: i64 = 60 * 60 * 1000;

fn corrupt(table: &str) -> HostError {
    HostError(format!("ez_sync: unreadable row in {table}"))
}

fn text(value: &Value, table: &str) -> Result<String, HostError> {
    value.as_str().map(Into::into).ok_or_else(|| corrupt(table))
}

fn int(value: &Value, table: &str) -> Result<i64, HostError> {
    match value.as_f64() {
        Some(number) if number == (number as i64) as f64 => Ok(number as i64),
        _ => Err(corrupt(table)),
    }
}

fn json(value: &Value, table: &str) -> Result<Value, HostError> {
    match value {
        Value::Null => Ok(Value::Null),
        Value::String(text) => Value::from_json(text).map_err(|_| corrupt(table)),
        _ => Err(corrupt(table)),
    }
}

/// A row's columns, when it has the `N` a query selects.
fn cells<'r, const N: usize>(row: &'r Row, table: &str) -> Result<&'r [Value; N], HostError> {
    row.as_slice().try_into().map_err(|_| corrupt(table))
}

const EVENTS: &str = "ez_sync_events";
const SKIPPED: &str = "ez_sync_skipped_remote_events";

impl Store {
    /// A store writing `dialect`.
    pub fn new(dialect: Dialect) -> Store {
        Store {
            dialect,
            pruned_at: Rc::new(Cell::new(None)),
        }
    }

    /// The dialect.
    pub fn dialect(&self) -> Dialect {
        self.dialect
    }

    /// Placeholder `n` (from 1).
    fn param(&self, n: usize) -> String {
        match self.dialect {
            Dialect::Sqlite => format!("?{n}"),
            Dialect::Postgres => format!("${n}"),
        }
    }

    /// Placeholder `n` of a JSON column, written as text.
    fn json_param(&self, n: usize) -> String {
        match self.dialect {
            Dialect::Sqlite => format!("?{n}"),
            Dialect::Postgres => format!("${n}::text::jsonb"),
        }
    }

    /// A JSON column read as text.
    fn json_column(&self, name: &str) -> String {
        match self.dialect {
            Dialect::Sqlite => name.into(),
            Dialect::Postgres => format!("{name}::text"),
        }
    }

    /// `WHERE` (from placeholder 1) and its parameters for `scope`.
    fn scope_where(&self, scope: Scope<'_>) -> (String, Vec<Param>) {
        match scope {
            Scope::All => (String::new(), Vec::new()),
            Scope::Collection(collection) => (
                format!(" WHERE collection = {}", self.param(1)),
                alloc::vec![collection.into()],
            ),
            Scope::Record(key) => (
                format!(
                    " WHERE collection = {} AND \"recordId\" = {}",
                    self.param(1),
                    self.param(2)
                ),
                alloc::vec![
                    key.collection.as_str().into(),
                    key.record_id.as_str().into()
                ],
            ),
        }
    }

    /// The scripts that create the tables, one statement each.
    pub fn schema(&self) -> &'static [&'static str] {
        match self.dialect {
            Dialect::Sqlite => SQLITE_SCHEMA,
            Dialect::Postgres => POSTGRES_SCHEMA,
        }
    }

    /// Create the tables when missing, or add what a later schema version brought. Run it in a
    /// transaction: concurrent contexts then see each other's result.
    pub async fn initialize(&self, ex: &dyn Executor) -> Result<(), HostError> {
        ex.query("CREATE TABLE IF NOT EXISTS ez_sync_meta (key TEXT PRIMARY KEY NOT NULL, value INTEGER NOT NULL)", &[])
            .await?;
        let rows = ex
            .query(
                "SELECT value FROM ez_sync_meta WHERE key = 'schema_version'",
                &[],
            )
            .await?;
        let stored = match rows.first() {
            Some(row) => Some(int(&cells::<1>(row, "ez_sync_meta")?[0], "ez_sync_meta")? as u32),
            None => None,
        };
        if !crate::needs_schema_upgrade(stored) {
            return Ok(());
        }
        for statement in self.schema() {
            ex.query(statement, &[]).await?;
        }
        let upsert = format!(
            "INSERT INTO ez_sync_meta (key, value) VALUES ('schema_version', {}) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            self.param(1)
        );
        ex.query(&upsert, &[Param::Int(SCHEMA_VERSION.into())])
            .await?;
        Ok(())
    }

    /// Append events in commit order, recording each id as applied, and prune applied ids past
    /// [`APPLIED_EVENT_RETENTION_MS`] from the newest event: the first time, then once the
    /// newest event is [`APPLIED_EVENT_PRUNE_INTERVAL_MS`] past the last prune.
    pub async fn append_events(
        &self,
        ex: &dyn Executor,
        events: &[StoredEvent],
    ) -> Result<(), HostError> {
        for (sql, params) in self.append_statements(events) {
            ex.query(&sql, &params).await?;
        }
        Ok(())
    }

    /// The statements of [`Store::append_events`], in order.
    pub fn append_statements(&self, events: &[StoredEvent]) -> Vec<(String, Vec<Param>)> {
        let Some(newest) = events.iter().map(|event| event.created_at).max() else {
            return Vec::new();
        };
        self.append_plan(events.len(), newest)
            .into_iter()
            .map(|(sql, rows)| {
                let params = match rows {
                    AppendRows::Events(range) => events[range]
                        .iter()
                        .flat_map(|event| {
                            let data = match &event.op {
                                Op::Create(data) | Op::Update(data) => data.clone(),
                                Op::Delete(id) => {
                                    Value::Object([("id", id.clone())].into_iter().collect::<Map>())
                                }
                            };
                            [
                                event.id.as_str().into(),
                                event.op.type_name().into(),
                                event.collection.as_str().into(),
                                Param::Text(data.to_json()),
                                event.record_id.as_str().into(),
                                Param::Int(event.created_at),
                            ]
                        })
                        .collect(),
                    AppendRows::Applied(range) => events[range]
                        .iter()
                        .flat_map(|event| [event.id.as_str().into(), Param::Int(event.created_at)])
                        .collect(),
                    AppendRows::Prune(before) => alloc::vec![Param::Int(before)],
                };
                (sql, params)
            })
            .collect()
    }

    /// The statements that append `count` events, newest written at `newest`, without their
    /// values, for a host that binds them itself (see [`AppendRows`]). Pruning counts as done
    /// once planned.
    pub fn append_plan(&self, count: usize, newest: i64) -> Vec<(String, AppendRows)> {
        let mut plan = Vec::new();
        let chunks = |size: usize| {
            (0..count)
                .step_by(size)
                .map(move |from| from..(from + size).min(count))
        };
        for range in chunks(MAX_PARAMS / 6) {
            let values: Vec<String> = (0..range.len())
                .map(|row| {
                    let n = row * 6;
                    format!(
                        "({}, {}, {}, {}, {}, {})",
                        self.param(n + 1),
                        self.param(n + 2),
                        self.param(n + 3),
                        self.json_param(n + 4),
                        self.param(n + 5),
                        self.param(n + 6)
                    )
                })
                .collect();
            plan.push((
                format!(
                    "INSERT INTO ez_sync_events (id, type, collection, data, \"recordId\", \"createdAt\") VALUES {}",
                    values.join(", ")
                ),
                AppendRows::Events(range),
            ));
        }
        let due = self
            .pruned_at
            .get()
            .is_none_or(|at| newest - at >= APPLIED_EVENT_PRUNE_INTERVAL_MS);
        if due {
            plan.push((
                format!(
                    "DELETE FROM ez_sync_applied_events WHERE \"appliedAt\" < {}",
                    self.param(1)
                ),
                AppendRows::Prune(newest - APPLIED_EVENT_RETENTION_MS),
            ));
            self.pruned_at.set(Some(newest));
        }
        for range in chunks(MAX_PARAMS / 2) {
            let values: Vec<String> = (0..range.len())
                .map(|row| format!("({}, {})", self.param(row * 2 + 1), self.param(row * 2 + 2)))
                .collect();
            plan.push((
                format!(
                    "INSERT INTO ez_sync_applied_events (\"eventId\", \"appliedAt\") VALUES {}",
                    values.join(", ")
                ),
                AppendRows::Applied(range),
            ));
        }
        plan
    }

    /// Whether an event with this id was appended, even if acknowledged since.
    pub async fn has_applied_event(
        &self,
        ex: &dyn Executor,
        event_id: &str,
    ) -> Result<bool, HostError> {
        let sql = format!(
            "SELECT 1 FROM ez_sync_applied_events WHERE \"eventId\" = {}",
            self.param(1)
        );
        Ok(!ex.query(&sql, &[event_id.into()]).await?.is_empty())
    }

    /// Pending events in commit order.
    pub async fn pending_events(
        &self,
        ex: &dyn Executor,
        scope: Scope<'_>,
    ) -> Result<Vec<StoredEvent>, HostError> {
        let (filter, params) = self.scope_where(scope);
        let sql = format!(
            "SELECT id, type, collection, {}, \"recordId\", \"createdAt\" FROM ez_sync_events{filter} ORDER BY seq",
            self.json_column("data")
        );
        ex.query(&sql, &params)
            .await?
            .iter()
            .map(read_event)
            .collect()
    }

    /// The records with pending events, as [`RecordKey::to_key_string`].
    pub async fn pending_records(&self, ex: &dyn Executor) -> Result<BTreeSet<String>, HostError> {
        let rows = ex
            .query(
                "SELECT DISTINCT collection, \"recordId\" FROM ez_sync_events",
                &[],
            )
            .await?;
        rows.iter()
            .map(|row| {
                let [collection, record_id] = cells(row, EVENTS)?;
                Ok(
                    RecordKey::new(text(collection, EVENTS)?, text(record_id, EVENTS)?)
                        .to_key_string(),
                )
            })
            .collect()
    }

    /// The id and collection of every pending event.
    pub async fn pending_keys(&self, ex: &dyn Executor) -> Result<Vec<PendingKey>, HostError> {
        let rows = ex
            .query(
                "SELECT id, collection FROM ez_sync_events ORDER BY seq",
                &[],
            )
            .await?;
        rows.iter()
            .map(|row| {
                let [id, collection] = cells(row, EVENTS)?;
                Ok(PendingKey {
                    id: text(id, EVENTS)?,
                    collection: text(collection, EVENTS)?,
                })
            })
            .collect()
    }

    /// Delete events by id.
    pub async fn delete_events(&self, ex: &dyn Executor, ids: &[&str]) -> Result<(), HostError> {
        for chunk in ids.chunks(MAX_PARAMS) {
            let placeholders: Vec<String> = (1..=chunk.len()).map(|n| self.param(n)).collect();
            let sql = format!(
                "DELETE FROM ez_sync_events WHERE id IN ({})",
                placeholders.join(", ")
            );
            let params: Vec<Param> = chunk.iter().map(|id| (*id).into()).collect();
            ex.query(&sql, &params).await?;
        }
        Ok(())
    }

    /// A collection's serialized pull checkpoint.
    pub async fn checkpoint(
        &self,
        ex: &dyn Executor,
        collection: &str,
    ) -> Result<Option<String>, HostError> {
        let sql = format!(
            "SELECT value FROM ez_sync_checkpoints WHERE collection = {}",
            self.param(1)
        );
        match ex.query(&sql, &[collection.into()]).await?.first() {
            Some(row) => Ok(Some(text(
                &cells::<1>(row, "ez_sync_checkpoints")?[0],
                "ez_sync_checkpoints",
            )?)),
            None => Ok(None),
        }
    }

    /// Replace a collection's checkpoint; `None` removes it.
    pub async fn save_checkpoint(
        &self,
        ex: &dyn Executor,
        collection: &str,
        value: Option<&str>,
    ) -> Result<(), HostError> {
        let (sql, params) = match value {
            None => (
                format!("DELETE FROM ez_sync_checkpoints WHERE collection = {}", self.param(1)),
                alloc::vec![collection.into()],
            ),
            Some(value) => (
                format!(
                    "INSERT INTO ez_sync_checkpoints (collection, value) VALUES ({}, {}) ON CONFLICT (collection) DO UPDATE SET value = excluded.value",
                    self.param(1),
                    self.param(2)
                ),
                alloc::vec![collection.into(), value.into()],
            ),
        };
        ex.query(&sql, &params).await?;
        Ok(())
    }

    /// The stored skipped remote events.
    pub async fn skipped_events(
        &self,
        ex: &dyn Executor,
        scope: Scope<'_>,
    ) -> Result<Vec<SkippedEvent>, HostError> {
        let (filter, params) = self.scope_where(scope);
        let sql = format!(
            "SELECT collection, \"recordId\", {} FROM ez_sync_skipped_remote_events{filter}",
            self.json_column("event")
        );
        let rows = ex.query(&sql, &params).await?;
        rows.iter()
            .map(|row| {
                let [collection, record_id, event] = cells(row, SKIPPED)?;
                let event = json(event, SKIPPED)?;
                Ok(SkippedEvent {
                    key: RecordKey::new(text(collection, SKIPPED)?, text(record_id, SKIPPED)?),
                    event: Event::from_value(&event).ok_or_else(|| corrupt(SKIPPED))?,
                })
            })
            .collect()
    }

    /// Store a record's skipped remote event, replacing any.
    pub async fn upsert_skipped_event(
        &self,
        ex: &dyn Executor,
        key: &RecordKey,
        event: &Event,
    ) -> Result<(), HostError> {
        let sql = format!(
            "INSERT INTO ez_sync_skipped_remote_events (collection, \"recordId\", event) VALUES ({}, {}, {}) ON CONFLICT (collection, \"recordId\") DO UPDATE SET event = excluded.event",
            self.param(1),
            self.param(2),
            self.json_param(3)
        );
        let params = [
            key.collection.as_str().into(),
            key.record_id.as_str().into(),
            Param::Text(event.to_value().to_json()),
        ];
        ex.query(&sql, &params).await?;
        Ok(())
    }

    /// Remove the skipped remote events of these records.
    pub async fn remove_skipped_events(
        &self,
        ex: &dyn Executor,
        keys: &[RecordKey],
    ) -> Result<(), HostError> {
        for key in keys {
            let (filter, params) = self.scope_where(Scope::Record(key));
            ex.query(
                &format!("DELETE FROM ez_sync_skipped_remote_events{filter}"),
                &params,
            )
            .await?;
        }
        Ok(())
    }

    /// The last revision seen of a record.
    pub async fn revision(
        &self,
        ex: &dyn Executor,
        key: &RecordKey,
    ) -> Result<Option<u64>, HostError> {
        let (filter, params) = self.scope_where(Scope::Record(key));
        let rows = ex
            .query(
                &format!("SELECT rev FROM ez_sync_revisions{filter}"),
                &params,
            )
            .await?;
        match rows.first() {
            Some(row) => Ok(Some(int(
                &cells::<1>(row, "ez_sync_revisions")?[0],
                "ez_sync_revisions",
            )? as u64)),
            None => Ok(None),
        }
    }

    /// Store a record's revision, replacing any.
    pub async fn upsert_revision(
        &self,
        ex: &dyn Executor,
        key: &RecordKey,
        rev: u64,
    ) -> Result<(), HostError> {
        let sql = format!(
            "INSERT INTO ez_sync_revisions (collection, \"recordId\", rev) VALUES ({}, {}, {}) ON CONFLICT (collection, \"recordId\") DO UPDATE SET rev = excluded.rev",
            self.param(1),
            self.param(2),
            self.param(3)
        );
        let params = [
            key.collection.as_str().into(),
            key.record_id.as_str().into(),
            Param::Int(rev as i64),
        ];
        ex.query(&sql, &params).await?;
        Ok(())
    }

    /// Forget a collection's revisions so a full re-pull applies its records again. Records with
    /// pending events keep theirs: their pushes are numbered from it.
    pub async fn remove_revisions(
        &self,
        ex: &dyn Executor,
        collection: &str,
    ) -> Result<(), HostError> {
        let p = self.param(1);
        let sql = format!(
            "DELETE FROM ez_sync_revisions WHERE collection = {p} AND \"recordId\" NOT IN (SELECT \"recordId\" FROM ez_sync_events WHERE collection = {p})"
        );
        ex.query(&sql, &[collection.into()]).await?;
        Ok(())
    }
}

fn read_event(row: &Row) -> Result<StoredEvent, HostError> {
    let [id, kind, collection, data, record_id, created_at] = cells(row, EVENTS)?;
    let record_id = text(record_id, EVENTS)?;
    let data = json(data, EVENTS)?;
    let op = match kind.as_str() {
        Some("create") => Op::Create(data),
        Some("update") => Op::Update(data),
        // Older outboxes kept only the record id of a delete.
        Some("delete") => Op::Delete(match data.get("id") {
            Some(id) => id.clone(),
            None => coerce_record_id(&record_id),
        }),
        _ => return Err(corrupt(EVENTS)),
    };
    Ok(StoredEvent {
        id: text(id, EVENTS)?,
        collection: text(collection, EVENTS)?,
        record_id,
        op,
        created_at: int(created_at, EVENTS)?,
    })
}

const SQLITE_SCHEMA: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS ez_sync_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, collection TEXT NOT NULL, data TEXT, recordId TEXT NOT NULL, createdAt INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS ez_sync_events_collection_seq ON ez_sync_events (collection, seq)",
    "CREATE INDEX IF NOT EXISTS ez_sync_events_record ON ez_sync_events (collection, recordId)",
    "DROP TABLE IF EXISTS ez_sync_dirty_records",
    "CREATE TABLE IF NOT EXISTS ez_sync_applied_events (eventId TEXT PRIMARY KEY NOT NULL, appliedAt INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS ez_sync_applied_events_applied_at ON ez_sync_applied_events (appliedAt)",
    "CREATE TABLE IF NOT EXISTS ez_sync_checkpoints (collection TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS ez_sync_skipped_remote_events (collection TEXT NOT NULL, recordId TEXT NOT NULL, event TEXT NOT NULL, PRIMARY KEY (collection, recordId))",
    "CREATE TABLE IF NOT EXISTS ez_sync_revisions (collection TEXT NOT NULL, recordId TEXT NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY (collection, recordId))",
];

const POSTGRES_SCHEMA: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS ez_sync_events (seq BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, collection TEXT NOT NULL, data JSONB, \"recordId\" TEXT NOT NULL, \"createdAt\" BIGINT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS ez_sync_events_collection_seq ON ez_sync_events (collection, seq)",
    "CREATE INDEX IF NOT EXISTS ez_sync_events_record ON ez_sync_events (collection, \"recordId\")",
    "DROP TABLE IF EXISTS ez_sync_dirty_records",
    "CREATE TABLE IF NOT EXISTS ez_sync_applied_events (\"eventId\" TEXT PRIMARY KEY, \"appliedAt\" BIGINT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS ez_sync_applied_events_applied_at ON ez_sync_applied_events (\"appliedAt\")",
    "CREATE TABLE IF NOT EXISTS ez_sync_checkpoints (collection TEXT PRIMARY KEY, value TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS ez_sync_skipped_remote_events (collection TEXT NOT NULL, \"recordId\" TEXT NOT NULL, event JSONB NOT NULL, PRIMARY KEY (collection, \"recordId\"))",
    "CREATE TABLE IF NOT EXISTS ez_sync_revisions (collection TEXT NOT NULL, \"recordId\" TEXT NOT NULL, rev BIGINT NOT NULL, PRIMARY KEY (collection, \"recordId\"))",
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{block_on, Recorder, Sqlite};
    use alloc::vec;

    fn event(id: &str, record: &str, op: Op, created_at: i64) -> StoredEvent {
        StoredEvent {
            id: id.into(),
            collection: "todos".into(),
            record_id: record.into(),
            op,
            created_at,
        }
    }

    fn row(entries: &[(&str, Value)]) -> Value {
        Value::Object(entries.iter().cloned().collect())
    }

    fn sqlite() -> (Sqlite, Store) {
        let db = Sqlite::new();
        let store = Store::new(Dialect::Sqlite);
        block_on(store.initialize(&db)).unwrap();
        (db, store)
    }

    #[test]
    fn initializes_once_per_schema_version() {
        let (db, store) = sqlite();
        assert_eq!(store.dialect(), Dialect::Sqlite);
        // Already current: only the meta table and version are read.
        let recorder = Recorder::answering(vec![Ok(vec![]), Ok(vec![vec![6.0.into()]])]);
        block_on(store.initialize(&recorder)).unwrap();
        assert_eq!(recorder.sql().len(), 2);
        block_on(store.initialize(&db)).unwrap();
        // An older version runs the script again.
        db.0.execute("UPDATE ez_sync_meta SET value = 5", [])
            .unwrap();
        block_on(store.initialize(&db)).unwrap();
        let version: i64 =
            db.0.query_row("SELECT value FROM ez_sync_meta", [], |r| r.get(0))
                .unwrap();
        assert_eq!(version, 6);
        let unreadable = Recorder::answering(vec![Ok(vec![]), Ok(vec![vec!["x".into()]])]);
        assert!(block_on(store.initialize(&unreadable)).is_err());
        let failing = Recorder::answering(vec![Err("closed".into())]);
        assert_eq!(block_on(store.initialize(&failing)), Err("closed".into()));
    }

    #[test]
    fn outbox_round_trip() {
        let (db, store) = sqlite();
        let data = row(&[("id", 1.0.into()), ("title", "a".into())]);
        block_on(store.append_events(&db, &[])).unwrap();
        block_on(store.append_events(
            &db,
            &[
                event("e1", "1", Op::Create(data.clone()), 10),
                event("e2", "1", Op::Update(row(&[("title", "b".into())])), 11),
            ],
        ))
        .unwrap();
        block_on(store.append_events(&db, &[event("e3", "2", Op::Delete(2.0.into()), 12)]))
            .unwrap();

        let pending = block_on(store.pending_events(&db, Scope::All)).unwrap();
        assert_eq!(
            pending.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            ["e1", "e2", "e3"]
        );
        assert_eq!(pending[0], event("e1", "1", Op::Create(data), 10));
        assert_eq!(pending[2].op, Op::Delete(2.0.into()));
        let key = RecordKey::new("todos", "1");
        assert_eq!(
            block_on(store.pending_events(&db, Scope::Record(&key)))
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            block_on(store.pending_events(&db, Scope::Collection("lists")))
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            block_on(store.pending_keys(&db)).unwrap(),
            ["e1", "e2", "e3"].map(|id| PendingKey {
                id: id.into(),
                collection: "todos".into()
            })
        );

        block_on(store.delete_events(&db, &[])).unwrap();
        block_on(store.delete_events(&db, &["e1", "e3"])).unwrap();
        assert_eq!(
            block_on(store.pending_events(&db, Scope::All))
                .unwrap()
                .len(),
            1
        );
        assert!(block_on(store.has_applied_event(&db, "e1")).unwrap());
        assert!(!block_on(store.has_applied_event(&db, "e9")).unwrap());

        // Applied ids are pruned a day after the newest event.
        block_on(store.append_events(
            &db,
            &[event(
                "e4",
                "3",
                Op::Delete(3.0.into()),
                10 + APPLIED_EVENT_RETENTION_MS + 1,
            )],
        ))
        .unwrap();
        assert!(!block_on(store.has_applied_event(&db, "e1")).unwrap());
        assert!(block_on(store.has_applied_event(&db, "e4")).unwrap());

        // Then at most once an hour of event time.
        let late = 10 + APPLIED_EVENT_RETENTION_MS + 1;
        block_on(store.append_events(&db, &[event("e5", "5", Op::Delete(5.0.into()), 5)])).unwrap();
        block_on(store.append_events(&db, &[event("e6", "6", Op::Delete(6.0.into()), late + 1)]))
            .unwrap();
        assert!(block_on(store.has_applied_event(&db, "e5")).unwrap());
        let next = late + APPLIED_EVENT_PRUNE_INTERVAL_MS;
        block_on(
            store
                .clone()
                .append_events(&db, &[event("e7", "7", Op::Delete(7.0.into()), next)]),
        )
        .unwrap();
        assert!(!block_on(store.has_applied_event(&db, "e5")).unwrap());
    }

    #[test]
    fn long_lists_bind_at_most_a_hundred_parameters_a_statement() {
        // The test database allows 100, like SQLite in Durable Objects.
        let (db, store) = sqlite();
        let ids: Vec<String> = (0..120).map(|n| format!("e{n:03}")).collect();
        let events: Vec<StoredEvent> = ids
            .iter()
            .map(|id| event(id, id, Op::Delete(1.0.into()), 1))
            .collect();
        block_on(store.append_events(&db, &events)).unwrap();
        assert_eq!(block_on(store.pending_keys(&db)).unwrap().len(), 120);
        let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
        block_on(store.delete_events(&db, &ids)).unwrap();
        assert!(block_on(store.pending_keys(&db)).unwrap().is_empty());
        assert!(block_on(store.has_applied_event(&db, "e119")).unwrap());
    }

    #[test]
    fn reads_outboxes_of_the_typescript_adapters() {
        let (db, store) = sqlite();
        db.0.execute_batch(
            "INSERT INTO ez_sync_events (id, type, collection, data, recordId, createdAt) VALUES
               ('old', 'delete', 'todos', NULL, '7', 1),
               ('text', 'delete', 'todos', '{\"id\":\"07\"}', '07', 2)",
        )
        .unwrap();
        let ops: Vec<Op> = block_on(store.pending_events(&db, Scope::All))
            .unwrap()
            .into_iter()
            .map(|e| e.op)
            .collect();
        assert_eq!(ops, [Op::Delete(7.0.into()), Op::Delete("07".into())]);
    }

    #[test]
    fn push_events_carry_delete_times() {
        let delete = event("e1", "1", Op::Delete(1.0.into()), 5).to_push_event();
        assert_eq!(
            (delete.event_id.as_deref(), delete.deleted_at),
            (Some("e1"), Some(5.0))
        );
        let create = event("e2", "1", Op::Create(Value::Null), 5);
        assert_eq!(create.to_push_event().deleted_at, None);
        assert_eq!(create.record_key(), RecordKey::new("todos", "1"));
    }

    #[test]
    fn checkpoints() {
        let (db, store) = sqlite();
        assert_eq!(block_on(store.checkpoint(&db, "todos")).unwrap(), None);
        block_on(store.save_checkpoint(&db, "todos", Some("1"))).unwrap();
        block_on(store.save_checkpoint(&db, "todos", Some("2"))).unwrap();
        assert_eq!(
            block_on(store.checkpoint(&db, "todos")).unwrap().as_deref(),
            Some("2")
        );
        block_on(store.save_checkpoint(&db, "todos", None)).unwrap();
        assert_eq!(block_on(store.checkpoint(&db, "todos")).unwrap(), None);
    }

    #[test]
    fn skipped_events() {
        let (db, store) = sqlite();
        let a = RecordKey::new("todos", "1");
        let b = RecordKey::new("lists", "2");
        let first = Event::new("todos", Op::Update(row(&[("id", 1.0.into())]))).with_rev(Some(2));
        let second = Event::new("todos", Op::Delete(1.0.into()));
        block_on(store.upsert_skipped_event(&db, &a, &first)).unwrap();
        block_on(store.upsert_skipped_event(&db, &a, &second)).unwrap();
        block_on(store.upsert_skipped_event(&db, &b, &first)).unwrap();
        assert_eq!(
            block_on(store.skipped_events(&db, Scope::Record(&a))).unwrap(),
            [SkippedEvent {
                key: a.clone(),
                event: second
            }]
        );
        assert_eq!(
            block_on(store.skipped_events(&db, Scope::All))
                .unwrap()
                .len(),
            2
        );
        block_on(store.remove_skipped_events(&db, &[a, b])).unwrap();
        assert!(block_on(store.skipped_events(&db, Scope::All))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn revisions_outlive_a_reset_while_writes_are_pending() {
        let (db, store) = sqlite();
        let pending = RecordKey::new("todos", "1");
        let settled = RecordKey::new("todos", "2");
        assert_eq!(block_on(store.revision(&db, &pending)).unwrap(), None);
        block_on(store.upsert_revision(&db, &pending, 1)).unwrap();
        block_on(store.upsert_revision(&db, &pending, 3)).unwrap();
        block_on(store.upsert_revision(&db, &settled, 4)).unwrap();
        block_on(store.append_events(&db, &[event("e1", "1", Op::Update(Value::Null), 1)]))
            .unwrap();
        block_on(store.remove_revisions(&db, "todos")).unwrap();
        assert_eq!(block_on(store.revision(&db, &pending)).unwrap(), Some(3));
        assert_eq!(block_on(store.revision(&db, &settled)).unwrap(), None);
    }

    #[test]
    fn unreadable_rows_are_errors() {
        let store = Store::new(Dialect::Sqlite);
        let answer = |rows: Vec<Row>| Recorder::answering(vec![Ok(rows)]);
        let good = || -> Row {
            vec![
                "e".into(),
                "create".into(),
                "t".into(),
                Value::Null,
                "1".into(),
                1.0.into(),
            ]
        };
        let mut bad_rows = Vec::new();
        for (index, value) in [
            (0, Value::Null),
            (1, "upsert".into()),
            (2, Value::Null),
            (3, "{".into()),
            (3, 1.0.into()),
            (4, Value::Null),
            (5, 1.5.into()),
        ] {
            let mut row = good();
            row[index] = value;
            bad_rows.push(row);
        }
        bad_rows.push(vec![]);
        for row in bad_rows {
            assert_eq!(
                block_on(store.pending_events(&answer(vec![row]), Scope::All)),
                Err(HostError(
                    "ez_sync: unreadable row in ez_sync_events".into()
                ))
            );
        }
        assert!(block_on(store.pending_events(&answer(vec![good()]), Scope::All)).is_ok());
        assert!(block_on(store.pending_keys(&answer(vec![vec!["e".into()]]))).is_err());
        assert!(
            block_on(store.pending_keys(&answer(vec![vec!["e".into(), Value::Null]]))).is_err()
        );
        for row in [
            vec!["t".into()],
            vec![Value::Null, "1".into()],
            vec!["t".into(), Value::Null],
        ] {
            assert!(block_on(store.pending_records(&answer(vec![row]))).is_err());
        }
        let records = block_on(store.pending_records(&answer(vec![vec!["t".into(), "1".into()]])));
        assert_eq!(
            records.unwrap().into_iter().collect::<Vec<_>>(),
            ["t\u{0}1"]
        );
        assert!(
            block_on(store.pending_records(&Recorder::answering(vec![Err("closed".into())])))
                .is_err()
        );
        let short_meta = Recorder::answering(vec![Ok(vec![]), Ok(vec![vec![]])]);
        assert!(block_on(store.initialize(&short_meta)).is_err());
        assert!(
            block_on(store.pending_keys(&answer(vec![vec![Value::Null, "t".into()]]))).is_err()
        );
        assert!(block_on(store.checkpoint(&answer(vec![vec![Value::Null]]), "t")).is_err());
        assert!(block_on(store.checkpoint(&answer(vec![vec![]]), "t")).is_err());
        assert!(block_on(
            store.revision(&answer(vec![vec!["1".into()]]), &RecordKey::new("t", "1"))
        )
        .is_err());
        assert!(
            block_on(store.revision(&answer(vec![vec![]]), &RecordKey::new("t", "1"))).is_err()
        );
        let skipped = |row: Row| block_on(store.skipped_events(&answer(vec![row]), Scope::All));
        assert!(skipped(vec!["t".into(), "1".into(), r#"{"type":"x"}"#.into()]).is_err());
        assert!(skipped(vec!["t".into(), "1".into()]).is_err());
        assert!(skipped(vec!["t".into(), "1".into(), "{".into()]).is_err());
        assert!(skipped(vec![
            Value::Null,
            "1".into(),
            r#"{"type":"delete","collection":"t"}"#.into()
        ])
        .is_err());
        assert!(skipped(vec![
            "t".into(),
            Value::Null,
            r#"{"type":"delete","collection":"t"}"#.into()
        ])
        .is_err());
        assert!(skipped(vec![
            "t".into(),
            "1".into(),
            r#"{"type":"delete","collection":"t"}"#.into()
        ])
        .is_ok());
    }

    #[test]
    fn host_failures_propagate() {
        let store = Store::new(Dialect::Sqlite);
        let key = RecordKey::new("t", "1");
        let fail = || Recorder::answering(vec![Err("closed".into())]);
        let fail_second = || Recorder::answering(vec![Ok(vec![]), Err("closed".into())]);
        let create = [event("e", "1", Op::Create(Value::Null), 1)];
        assert!(block_on(store.append_events(&fail(), &create)).is_err());
        assert!(block_on(store.has_applied_event(&fail(), "e")).is_err());
        assert!(block_on(store.pending_events(&fail(), Scope::All)).is_err());
        assert!(block_on(store.pending_keys(&fail())).is_err());
        assert!(block_on(store.delete_events(&fail(), &["e"])).is_err());
        assert!(block_on(store.checkpoint(&fail(), "t")).is_err());
        assert!(block_on(store.save_checkpoint(&fail(), "t", None)).is_err());
        assert!(block_on(store.skipped_events(&fail(), Scope::All)).is_err());
        assert!(block_on(store.upsert_skipped_event(
            &fail(),
            &key,
            &Event::new("t", Op::Delete(Value::Null))
        ))
        .is_err());
        assert!(
            block_on(store.remove_skipped_events(&fail(), core::slice::from_ref(&key))).is_err()
        );
        assert!(block_on(store.revision(&fail(), &key)).is_err());
        assert!(block_on(store.upsert_revision(&fail(), &key, 1)).is_err());
        assert!(block_on(store.remove_revisions(&fail(), "t")).is_err());
        assert!(block_on(store.initialize(&fail_second())).is_err());
        let fail_script = Recorder::answering(vec![Ok(vec![]), Ok(vec![]), Err("closed".into())]);
        assert!(block_on(store.initialize(&fail_script)).is_err());
        let mut answers = vec![Ok(vec![]); 2 + SQLITE_SCHEMA.len()];
        answers.push(Err("closed".into()));
        assert!(block_on(store.initialize(&Recorder::answering(answers))).is_err());
    }

    #[test]
    fn postgres_statements() {
        let store = Store::new(Dialect::Postgres);
        let db = Recorder::default();
        let key = RecordKey::new("todos", "1");
        block_on(store.initialize(&db)).unwrap();
        block_on(store.append_events(&db, &[event("e1", "1", Op::Create(Value::Null), 1)]))
            .unwrap();
        block_on(store.pending_events(&db, Scope::Collection("todos"))).unwrap();
        block_on(store.upsert_skipped_event(
            &db,
            &key,
            &Event::new("todos", Op::Delete(1.0.into())),
        ))
        .unwrap();
        block_on(store.skipped_events(&db, Scope::Record(&key))).unwrap();
        block_on(store.remove_revisions(&db, "todos")).unwrap();
        let sql = db.sql();
        assert_eq!(&sql[2..2 + POSTGRES_SCHEMA.len()], POSTGRES_SCHEMA);
        let tail = &sql[3 + POSTGRES_SCHEMA.len()..];
        assert_eq!(
            tail,
            [
                "INSERT INTO ez_sync_events (id, type, collection, data, \"recordId\", \"createdAt\") VALUES ($1, $2, $3, $4::text::jsonb, $5, $6)",
                "DELETE FROM ez_sync_applied_events WHERE \"appliedAt\" < $1",
                "INSERT INTO ez_sync_applied_events (\"eventId\", \"appliedAt\") VALUES ($1, $2)",
                "SELECT id, type, collection, data::text, \"recordId\", \"createdAt\" FROM ez_sync_events WHERE collection = $1 ORDER BY seq",
                "INSERT INTO ez_sync_skipped_remote_events (collection, \"recordId\", event) VALUES ($1, $2, $3::text::jsonb) ON CONFLICT (collection, \"recordId\") DO UPDATE SET event = excluded.event",
                "SELECT collection, \"recordId\", event::text FROM ez_sync_skipped_remote_events WHERE collection = $1 AND \"recordId\" = $2",
                "DELETE FROM ez_sync_revisions WHERE collection = $1 AND \"recordId\" NOT IN (SELECT \"recordId\" FROM ez_sync_events WHERE collection = $1)",
            ]
        );
    }
}
