//! The count of writes not yet confirmed by the backend (`SyncClient.getPendingWrites`).

use alloc::string::String;
use alloc::vec::Vec;

/// Outbox events not yet confirmed by the backend.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PendingWrites {
    /// Pending events, parked ones included. Two writes to one record count twice.
    pub total: u64,
    /// Of those, how many are parked after a permanent refusal.
    pub rejected: u64,
    /// `total` per collection, in the order first seen; collections with nothing pending are
    /// left out.
    pub by_collection: Vec<(String, u64)>,
}

impl PendingWrites {
    /// Count the outbox's `(event id, collection)` pairs; `parked` says which ids are parked.
    pub fn count<'a>(
        events: impl IntoIterator<Item = (&'a str, &'a str)>,
        parked: impl Fn(&str) -> bool,
    ) -> PendingWrites {
        let mut pending = PendingWrites::default();
        for (event_id, collection) in events {
            pending.total += 1;
            if parked(event_id) {
                pending.rejected += 1;
            }
            match pending
                .by_collection
                .iter_mut()
                .find(|(name, _)| name == collection)
            {
                Some((_, count)) => *count += 1,
                None => pending.by_collection.push((collection.into(), 1)),
            }
        }
        pending
    }

    /// The pending count of `collection`.
    pub fn of(&self, collection: &str) -> u64 {
        self.by_collection
            .iter()
            .find(|(name, _)| name == collection)
            .map_or(0, |(_, count)| *count)
    }

    /// Whether two counts are the same whatever the collections' order, so an observer is only
    /// called on a change.
    pub fn same(&self, other: &PendingWrites) -> bool {
        self.total == other.total
            && self.rejected == other.rejected
            && self.by_collection.len() == other.by_collection.len()
            && self
                .by_collection
                .iter()
                .all(|(name, count)| other.of(name) == *count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_per_collection_and_parked() {
        let events = [("e1", "todos"), ("e2", "lists"), ("e3", "todos")];
        let pending = PendingWrites::count(events, |id| id == "e3");
        assert_eq!(pending.total, 3);
        assert_eq!(pending.rejected, 1);
        assert_eq!(
            pending.by_collection,
            [("todos".into(), 2), ("lists".into(), 1)]
        );
        assert_eq!((pending.of("todos"), pending.of("none")), (2, 0));
    }

    #[test]
    fn compares_whatever_the_order() {
        let a = PendingWrites::count([("1", "a"), ("2", "b")], |_| false);
        let b = PendingWrites::count([("2", "b"), ("1", "a")], |_| false);
        assert!(a.same(&b));
        assert!(!a.same(&PendingWrites::count([("1", "a")], |_| false)));
        assert!(!a.same(&PendingWrites::count([("1", "a"), ("2", "b")], |_| true)));
        assert!(!a.same(&PendingWrites {
            total: 2,
            rejected: 0,
            by_collection: Vec::new()
        }));
        assert!(!a.same(&PendingWrites::count([("1", "a"), ("2", "a")], |_| false)));
    }
}
