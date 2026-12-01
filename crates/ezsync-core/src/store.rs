//! The local-change store (`ILocalChangeStore` in TypeScript), as statements run inside a
//! transaction the engine already opened.

use ezsync_protocol::{EventType, Row};
use serde_json::Value;

use crate::sql::{self, Dialect, Statements};
use crate::{Error, Result, Transaction};

/// How long a record of an applied event is kept (ADR-8): 24 hours.
const APPLIED_EVENT_RETENTION_MS: u64 = 24 * 60 * 60 * 1000;

/// The checkpoint key the client id is stored under, as in `client-core`'s `client-id.ts`.
pub(crate) const CLIENT_ID_KEY: &str = "ez_sync:client_id";

pub(crate) struct PendingEvent {
    pub id: String,
    pub kind: EventType,
    pub collection: String,
    pub data: Option<Row>,
    pub record_id: String,
}

pub(crate) struct Store {
    pub dialect: Dialect,
    st: Statements,
}

impl Store {
    pub fn new(dialect: Dialect) -> Self {
        Store {
            dialect,
            st: Statements::new(dialect),
        }
    }

    pub async fn initialize(&self, tx: &mut impl Transaction) -> Result<()> {
        tx.exec(sql::CREATE_META, &[]).await?;
        let version = first(tx.exec(sql::READ_VERSION, &[]).await?)
            .and_then(|v| as_i64(&v))
            .unwrap_or(0);
        if version >= sql::SCHEMA_VERSION {
            return Ok(());
        }
        for statement in self.dialect.schema() {
            tx.exec(statement, &[]).await?;
        }
        tx.exec(sql::WRITE_VERSION, &[]).await?;
        Ok(())
    }

    /// Append an event and record it as applied, in the caller's transaction (ADR-3, ADR-8).
    pub async fn append_event(
        &self,
        tx: &mut impl Transaction,
        id: &str,
        kind: EventType,
        collection: &str,
        data: Option<&Row>,
        record_id: &str,
        now: u64,
    ) -> Result<()> {
        let kind = match kind {
            EventType::Create => "create",
            EventType::Update => "update",
            EventType::Delete => "delete",
        };
        let data = match data {
            Some(row) => Value::String(Value::Object(row.clone()).to_string()),
            None => Value::Null,
        };
        tx.exec(
            &self.dialect.append_event(),
            &[
                id.into(),
                kind.into(),
                collection.into(),
                data,
                record_id.into(),
                now.into(),
            ],
        )
        .await?;
        tx.exec(&self.st.applied_event, &[id.into(), now.into()])
            .await?;
        tx.exec(
            &self.st.prune_applied,
            &[now.saturating_sub(APPLIED_EVENT_RETENTION_MS).into()],
        )
        .await?;
        Ok(())
    }

    pub async fn pending_events(&self, tx: &mut impl Transaction) -> Result<Vec<PendingEvent>> {
        let result = tx.exec(sql::PENDING_EVENTS, &[]).await?;
        result
            .rows
            .into_iter()
            .map(|row| {
                let [id, kind, collection, data, record_id]: [Value; 5] = row
                    .try_into()
                    .map_err(|_| Error::Storage("unexpected outbox row".into()))?;
                Ok(PendingEvent {
                    id: as_string(id)?,
                    kind: match kind.as_str() {
                        Some("create") => EventType::Create,
                        Some("update") => EventType::Update,
                        Some("delete") => EventType::Delete,
                        _ => return Err(Error::Storage(format!("unknown event type {kind}"))),
                    },
                    collection: as_string(collection)?,
                    data: parse_row(data)?,
                    record_id: as_string(record_id)?,
                })
            })
            .collect()
    }

    pub async fn count_pending(&self, tx: &mut impl Transaction) -> Result<u64> {
        Ok(first(tx.exec(sql::COUNT_PENDING, &[]).await?)
            .and_then(|v| as_i64(&v))
            .unwrap_or(0) as u64)
    }

    pub async fn count_pending_for(
        &self,
        tx: &mut impl Transaction,
        collection: &str,
        record_id: &str,
    ) -> Result<u64> {
        let r = tx
            .exec(
                &self.st.pending_for_record,
                &[collection.into(), record_id.into()],
            )
            .await?;
        Ok(first(r).and_then(|v| as_i64(&v)).unwrap_or(0) as u64)
    }

    /// A record's pending writes, in commit order: their type and data.
    pub async fn record_events(
        &self,
        tx: &mut impl Transaction,
        collection: &str,
        record_id: &str,
    ) -> Result<Vec<(EventType, Option<Row>)>> {
        let r = tx
            .exec(
                &self.st.record_events,
                &[collection.into(), record_id.into()],
            )
            .await?;
        r.rows
            .into_iter()
            .map(|row| {
                let mut row = row.into_iter();
                let kind = match row.next().as_ref().and_then(Value::as_str) {
                    Some("create") => EventType::Create,
                    Some("update") => EventType::Update,
                    _ => EventType::Delete,
                };
                Ok((kind, parse_row(row.next().unwrap_or(Value::Null))?))
            })
            .collect()
    }

    pub async fn delete_event(&self, tx: &mut impl Transaction, id: &str) -> Result<()> {
        tx.exec(&self.st.delete_event, &[id.into()]).await.map(drop)
    }

    pub async fn delete_record_events(
        &self,
        tx: &mut impl Transaction,
        collection: &str,
        record_id: &str,
    ) -> Result<()> {
        tx.exec(
            &self.st.delete_record_events,
            &[collection.into(), record_id.into()],
        )
        .await
        .map(drop)
    }

    pub async fn get_checkpoint(
        &self,
        tx: &mut impl Transaction,
        key: &str,
    ) -> Result<Option<String>> {
        match first(tx.exec(&self.st.get_checkpoint, &[key.into()]).await?) {
            Some(v) => as_string(v).map(Some),
            None => Ok(None),
        }
    }

    pub async fn save_checkpoint(
        &self,
        tx: &mut impl Transaction,
        key: &str,
        value: &str,
    ) -> Result<()> {
        tx.exec(&self.st.save_checkpoint, &[key.into(), value.into()])
            .await
            .map(drop)
    }

    pub async fn get_revision(
        &self,
        tx: &mut impl Transaction,
        collection: &str,
        record_id: &str,
    ) -> Result<u64> {
        let r = tx
            .exec(
                &self.st.get_revision,
                &[collection.into(), record_id.into()],
            )
            .await?;
        Ok(first(r).and_then(|v| as_i64(&v)).unwrap_or(0) as u64)
    }

    pub async fn upsert_revision(
        &self,
        tx: &mut impl Transaction,
        collection: &str,
        record_id: &str,
        rev: u64,
    ) -> Result<()> {
        tx.exec(
            &self.st.upsert_revision,
            &[collection.into(), record_id.into(), rev.into()],
        )
        .await
        .map(drop)
    }
}

fn first(result: crate::QueryResult) -> Option<Value> {
    result
        .rows
        .into_iter()
        .next()
        .and_then(|row| row.into_iter().next())
}

/// Integers come back as numbers, or as strings from drivers that keep 64-bit values exact.
pub(crate) fn as_i64(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn as_string(v: Value) -> Result<String> {
    match v {
        Value::String(s) => Ok(s),
        other => Err(Error::Storage(format!("expected text, got {other}"))),
    }
}

/// JSON columns come back as text on SQLite and as parsed objects from Postgres.
pub(crate) fn parse_row(v: Value) -> Result<Option<Row>> {
    match v {
        Value::Null => Ok(None),
        Value::Object(row) => Ok(Some(row)),
        Value::String(text) => match serde_json::from_str(&text) {
            Ok(Value::Object(row)) => Ok(Some(row)),
            Ok(Value::Null) => Ok(None),
            _ => Err(Error::Storage("unreadable event data".into())),
        },
        other => Err(Error::Storage(format!("unexpected event data {other}"))),
    }
}
