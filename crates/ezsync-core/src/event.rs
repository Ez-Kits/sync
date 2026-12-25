//! Change events: what the outbox stores, pushes send and pulls deliver.

use alloc::string::String;

use crate::value::Value;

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
}

impl Event {
    /// An event of `collection` with no revision or event id.
    pub fn new(collection: impl Into<String>, op: Op) -> Event {
        Event {
            collection: collection.into(),
            op,
            rev: None,
            event_id: None,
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
}
