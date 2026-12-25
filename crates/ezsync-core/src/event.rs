//! Change events: what the outbox stores, pushes send and pulls deliver.

use alloc::string::String;

use crate::value::{Map, Value};

/// What an event does to its record.
#[derive(Clone, Debug, PartialEq)]
pub enum Op {
    /// Insert the row.
    Create(Value),
    /// Update the row with these fields (a whole row when pulled).
    Update(Value),
    /// Delete the record with this primary key.
    Delete(Value),
}

impl Op {
    /// The event type as the wire and the `ez_sync_events` table name it.
    pub fn type_name(&self) -> &'static str {
        match self {
            Op::Create(_) => "create",
            Op::Update(_) => "update",
            Op::Delete(_) => "delete",
        }
    }

    /// Whether this deletes the record.
    pub fn is_delete(&self) -> bool {
        matches!(self, Op::Delete(_))
    }
}

/// A change to one record of a collection.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    /// The collection.
    pub collection: String,
    /// The change.
    pub op: Op,
    /// The record revision the change was written as, on revisioned collections.
    pub rev: Option<u64>,
    /// The outbox event id, for a local write.
    pub event_id: Option<String>,
    /// When a delete happened, in milliseconds since the epoch, when known.
    pub deleted_at: Option<f64>,
}

impl Event {
    /// An event of `collection` with no revision or event id.
    pub fn new(collection: impl Into<String>, op: Op) -> Event {
        Event {
            collection: collection.into(),
            op,
            rev: None,
            event_id: None,
            deleted_at: None,
        }
    }

    /// The event with `rev`.
    pub fn with_rev(mut self, rev: Option<u64>) -> Event {
        self.rev = rev;
        self
    }

    /// The event with `event_id`.
    pub fn with_event_id(mut self, event_id: impl Into<String>) -> Event {
        self.event_id = Some(event_id.into());
        self
    }
}

impl Event {
    /// The event as the TypeScript client's `ChangeBusEvent` object: `type`, `collection`, then
    /// `data` (or `id` for a delete), `deletedAt`, `rev` and `eventId` when set.
    pub fn to_value(&self) -> Value {
        let mut map = Map::new();
        map.insert("type", self.op.type_name().into());
        map.insert("collection", self.collection.as_str().into());
        match &self.op {
            Op::Create(data) | Op::Update(data) => map.insert("data", data.clone()),
            Op::Delete(id) => map.insert("id", id.clone()),
        }
        if let Some(deleted_at) = self.deleted_at {
            map.insert("deletedAt", deleted_at.into());
        }
        if let Some(rev) = self.rev {
            map.insert("rev", (rev as f64).into());
        }
        if let Some(event_id) = &self.event_id {
            map.insert("eventId", event_id.as_str().into());
        }
        Value::Object(map)
    }

    /// Read a `ChangeBusEvent` object. `None` when it is not one: no known `type`, no string
    /// `collection`, or a `rev` that is not a whole number. Missing data reads as `null`.
    pub fn from_value(value: &Value) -> Option<Event> {
        let field = |name: &str| value.get(name).cloned().unwrap_or_default();
        let op = match value.get("type")?.as_str()? {
            "create" => Op::Create(field("data")),
            "update" => Op::Update(field("data")),
            "delete" => Op::Delete(field("id")),
            _ => return None,
        };
        let rev = match value.get("rev") {
            None | Some(Value::Null) => None,
            Some(rev) => Some(whole(rev.as_f64()?)?),
        };
        Some(Event {
            collection: value.get("collection")?.as_str()?.into(),
            op,
            rev,
            event_id: value.get("eventId").and_then(Value::as_str).map(Into::into),
            deleted_at: value.get("deletedAt").and_then(Value::as_f64),
        })
    }
}

/// A non-negative whole number as `u64`.
pub(crate) fn whole(number: f64) -> Option<u64> {
    ((0.0..=9_007_199_254_740_991.0).contains(&number) && number == (number as u64) as f64)
        .then_some(number as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_name_their_type() {
        let names = [
            Op::Create(Value::Null),
            Op::Update(Value::Null),
            Op::Delete(Value::Null),
        ]
        .map(|op| (op.type_name(), op.is_delete()));
        assert_eq!(
            names,
            [("create", false), ("update", false), ("delete", true)]
        );
        let event = Event::new("todos", Op::Delete(1.0.into()))
            .with_rev(Some(2))
            .with_event_id("e");
        assert_eq!((event.rev, event.event_id.as_deref()), (Some(2), Some("e")));
    }

    #[test]
    fn events_round_trip_as_change_bus_objects() {
        let mut delete = Event::new("todos", Op::Delete(1.0.into()))
            .with_rev(Some(3))
            .with_event_id("e");
        delete.deleted_at = Some(5.0);
        assert_eq!(
            delete.to_value().to_json(),
            r#"{"type":"delete","collection":"todos","id":1,"deletedAt":5,"rev":3,"eventId":"e"}"#
        );
        assert_eq!(Event::from_value(&delete.to_value()), Some(delete));
        for op in [Op::Create(Value::from("a")), Op::Update(Value::Null)] {
            let event = Event::new("todos", op);
            assert_eq!(Event::from_value(&event.to_value()), Some(event));
        }
        let read = |text: &str| Event::from_value(&Value::from_json(text).unwrap());
        assert_eq!(
            read(r#"{"type":"update","collection":"t","rev":null}"#),
            Some(Event::new("t", Op::Update(Value::Null)))
        );
        for bad in [
            r#"{"type":"upsert","collection":"t"}"#,
            r#"{"type":1,"collection":"t"}"#,
            r#"{"collection":"t"}"#,
            r#"{"type":"create"}"#,
            r#"{"type":"create","collection":1}"#,
            r#"{"type":"create","collection":"t","rev":"1"}"#,
            r#"{"type":"create","collection":"t","rev":1.5}"#,
        ] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }

    #[test]
    fn whole_numbers_only() {
        assert_eq!(whole(3.0), Some(3));
        assert_eq!([-1.0, 1.5, 1e300, f64::NAN].map(whole), [None; 4]);
    }
}
