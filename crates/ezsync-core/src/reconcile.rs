//! What a pulled (or push-refused) remote event does to a record with local writes: the rules of
//! ADR-12, ADR-13 and ADR-20 as pure decisions. The caller reads the record's stored revision
//! and pending writes, asks the conflict policy when told to, and carries out the [`Plan`] in
//! the pull transaction.

use alloc::collections::BTreeMap;
use alloc::string::String;

use crate::event::{Event, Op};
use crate::value::Value;

/// A conflict policy's decision.
#[derive(Clone, Debug, PartialEq)]
pub enum Decision {
    /// Keep the local writes; they are pushed later.
    Local,
    /// Take the remote event and drop the local writes.
    Remote,
    /// Take this merged data and push it.
    Merge(Value),
}

/// How a remote event relates to the record's local state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Arrival {
    /// At or below the stored revision: an echo already applied. Dropped.
    Stale,
    /// The record has no pending writes: applied as is.
    Apply,
    /// Within the pending writes' revision numbers: maybe this device's own echo. Kept as the
    /// record's skipped event until the writes are acknowledged.
    Echo,
    /// Another device's write over pending local writes: the conflict policy decides.
    Conflict,
}

/// Where a remote event stands. `rev` is the event's revision, `stored_rev` the record's stored
/// one (0 when none), `pending` the number of its pending writes. `push_conflict` marks the
/// server state a refused push returned: another device's write whatever its revision, and one
/// equal to the stored revision was decided already.
pub fn classify(rev: Option<u64>, stored_rev: u64, pending: usize, push_conflict: bool) -> Arrival {
    if let Some(rev) = rev {
        let stale = if push_conflict {
            rev == stored_rev
        } else {
            rev <= stored_rev
        };
        if stale {
            return Arrival::Stale;
        }
    }
    if pending == 0 {
        return Arrival::Apply;
    }
    match rev {
        Some(rev) if !push_conflict && rev <= stored_rev + pending as u64 => Arrival::Echo,
        _ => Arrival::Conflict,
    }
}

/// What to do with the record's stored skipped remote event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Skipped {
    /// Leave it.
    Keep,
    /// Store the remote event as the record's skipped event, replacing any.
    Remember,
    /// Remove the record's skipped event.
    Forget,
}

/// The writes that reconciling one remote event makes, in the pull transaction.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    /// The skipped remote event.
    pub skipped: Skipped,
    /// Store this as the record's revision.
    pub store_rev: Option<u64>,
    /// Delete the record's pending writes.
    pub delete_pending: bool,
    /// Append this write to the outbox (a merged decision), under a new event id.
    pub append: Option<Op>,
    /// Apply this event to the local table and announce it.
    pub apply: Option<Event>,
    /// The outbox gained a write: push again.
    pub needs_push: bool,
}

impl Plan {
    fn new(skipped: Skipped) -> Plan {
        Plan {
            skipped,
            store_rev: None,
            delete_pending: false,
            append: None,
            apply: None,
            needs_push: false,
        }
    }

    /// Nothing to write: a stale event.
    pub fn drop() -> Plan {
        Plan::new(Skipped::Keep)
    }

    /// Keep the event as the skipped one: an echo of pending writes.
    pub fn remember() -> Plan {
        Plan::new(Skipped::Remember)
    }

    /// Apply the event to a record without pending writes.
    pub fn apply(event: Event) -> Plan {
        Plan {
            store_rev: event.rev,
            apply: Some(event),
            ..Plan::new(Skipped::Forget)
        }
    }

    /// Carry out a conflict decision (`None` when there is no policy: the local writes win).
    /// `key` is the record's primary key and `pending` its pending writes in outbox order.
    ///
    /// Keeping local writes on an event without a revision skips it, for their acknowledgement
    /// to apply (ADR-13); with a revision it is applied with the writes replayed over it
    /// (ADR-20). Taking the remote event drops the writes; a merge replaces them with one write
    /// of the merged data, a create when the remote deleted the record.
    pub fn resolve(event: Event, key: Value, pending: &[Op], decision: Option<Decision>) -> Plan {
        match decision.unwrap_or(Decision::Local) {
            Decision::Local if event.rev.is_none() => Plan::remember(),
            Decision::Local => Plan::apply(replay_pending(event, key, pending)),
            Decision::Remote => Plan {
                delete_pending: true,
                ..Plan::apply(event)
            },
            Decision::Merge(data) => {
                let rev = event.rev;
                let deleted = event.op.is_delete();
                let merged = match event.op {
                    Op::Delete(_) => Event::new(event.collection, Op::Create(data.clone())),
                    Op::Create(_) => Event {
                        op: Op::Create(data.clone()),
                        ..event
                    },
                    Op::Update(_) => Event {
                        op: Op::Update(data.clone()),
                        ..event
                    },
                };
                let append = Some(if deleted {
                    Op::Create(data)
                } else {
                    Op::Update(data)
                });
                Plan {
                    store_rev: rev,
                    delete_pending: true,
                    append,
                    needs_push: true,
                    ..Plan::apply(merged)
                }
            }
        }
    }
}

/// The record after a "local" decision: the remote event with the pending writes replayed over
/// it. An update has nothing to merge into after a remote delete, so the record stays deleted
/// unless a pending create brings it back.
pub fn replay_pending(event: Event, key: Value, pending: &[Op]) -> Event {
    let mut row = match &event.op {
        Op::Delete(_) => None,
        Op::Create(data) | Op::Update(data) => Some(data.clone()),
    };
    for op in pending {
        row = match (op, row) {
            (Op::Delete(_), _) => None,
            (Op::Create(data), _) => Some(data.clone()),
            (Op::Update(data), Some(current)) => Some(spread(&current, data)),
            (Op::Update(_), None) => None,
        };
    }
    match row {
        Some(row) => Event {
            op: Op::Update(row),
            event_id: None,
            ..event
        },
        None if event.op.is_delete() => event,
        None => Event {
            op: Op::Delete(key),
            event_id: None,
            ..event
        },
    }
}

/// `{ ...base, ...over }`: fields of an object over another; anything else adds no fields.
fn spread(base: &Value, over: &Value) -> Value {
    match (base, over) {
        (Value::Object(base), Value::Object(over)) => Value::Object(base.spread(over)),
        (Value::Object(_), _) => base.clone(),
        (_, Value::Object(over)) => Value::Object(over.clone()),
        _ => Value::Object(Default::default()),
    }
}

/// The revision an acknowledgement stores: the acknowledged one when above the stored one (a
/// conflict decided meanwhile may have stored a higher one).
pub fn acknowledged_rev(acknowledged: Option<u64>, stored_rev: u64) -> Option<u64> {
    acknowledged.filter(|rev| *rev > stored_rev)
}

/// Whether a record's skipped event, settled by the acknowledgement that left it with no
/// pending writes, is applied: always without a revision, else only above the stored one.
pub fn applies_skipped(skipped_rev: Option<u64>, stored_rev: u64) -> bool {
    skipped_rev.is_none_or(|rev| rev > stored_rev)
}

/// Numbers a push's events per record, from each record's stored revision + 1 (ADR-20).
#[derive(Debug, Default)]
pub struct Numbering {
    last: BTreeMap<String, u64>,
}

impl Numbering {
    /// A numbering for one push.
    pub fn new() -> Numbering {
        Numbering::default()
    }

    /// Whether `record` was numbered already, so its stored revision need not be read.
    pub fn knows(&self, record: &str) -> bool {
        self.last.contains_key(record)
    }

    /// The next revision of `record` (a record key string). `stored` is its stored revision,
    /// read only when the numbering does not know the record yet.
    pub fn next(&mut self, record: &str, stored: Option<u64>) -> u64 {
        let last = self.last.get(record).copied().or(stored).unwrap_or(0);
        self.last.insert(record.into(), last + 1);
        last + 1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::Map;

    fn row(entries: &[(&str, Value)]) -> Value {
        Value::Object(entries.iter().cloned().collect::<Map>())
    }

    fn update(entries: &[(&str, Value)]) -> Op {
        Op::Update(row(entries))
    }

    fn remote(op: Op, rev: Option<u64>) -> Event {
        Event::new("todos", op).with_rev(rev)
    }

    #[test]
    fn classifies_remote_events() {
        use Arrival::*;
        assert_eq!(classify(Some(3), 3, 0, false), Stale);
        assert_eq!(classify(Some(2), 3, 1, false), Stale);
        assert_eq!(classify(Some(4), 3, 0, false), Apply);
        assert_eq!(classify(None, 0, 0, false), Apply);
        assert_eq!(classify(Some(4), 3, 1, false), Echo);
        assert_eq!(classify(Some(5), 3, 1, false), Conflict);
        assert_eq!(classify(None, 0, 2, false), Conflict);
        // A refused push's server state: only an equal revision was seen already.
        assert_eq!(classify(Some(3), 3, 1, true), Stale);
        assert_eq!(classify(Some(2), 3, 1, true), Conflict);
        assert_eq!(classify(Some(4), 3, 1, true), Conflict);
        assert_eq!(classify(Some(2), 3, 0, true), Apply);
    }

    #[test]
    fn plain_plans() {
        assert_eq!(Plan::drop().skipped, Skipped::Keep);
        assert_eq!(Plan::remember().skipped, Skipped::Remember);
        let event = remote(update(&[("id", 1.0.into())]), Some(4));
        let plan = Plan::apply(event.clone());
        assert_eq!(
            (plan.skipped, plan.store_rev, plan.apply),
            (Skipped::Forget, Some(4), Some(event))
        );
    }

    #[test]
    fn local_wins_without_revisions_skips_the_event() {
        let event = remote(update(&[("id", 1.0.into())]), None);
        assert_eq!(
            Plan::resolve(event.clone(), 1.0.into(), &[], None),
            Plan::remember()
        );
        assert_eq!(
            Plan::resolve(event, 1.0.into(), &[], Some(Decision::Local)),
            Plan::remember()
        );
    }

    #[test]
    fn local_wins_with_revisions_replays_the_writes() {
        let event = remote(
            update(&[
                ("id", 1.0.into()),
                ("title", "remote".into()),
                ("done", true.into()),
            ]),
            Some(5),
        );
        let pending = [update(&[("title", "local".into())])];
        let plan = Plan::resolve(event, 1.0.into(), &pending, None);
        assert_eq!(plan.store_rev, Some(5));
        assert_eq!(plan.skipped, Skipped::Forget);
        assert!(!plan.delete_pending && !plan.needs_push);
        assert_eq!(
            plan.apply,
            Some(remote(
                update(&[
                    ("id", 1.0.into()),
                    ("title", "local".into()),
                    ("done", true.into())
                ]),
                Some(5)
            ))
        );
    }

    #[test]
    fn remote_wins_drops_the_writes() {
        let event = remote(Op::Delete(1.0.into()), Some(5));
        let plan = Plan::resolve(event.clone(), 1.0.into(), &[], Some(Decision::Remote));
        assert!(plan.delete_pending);
        assert_eq!(plan.apply, Some(event));
        assert_eq!(plan.store_rev, Some(5));
    }

    #[test]
    fn merges_replace_the_writes_with_one() {
        let data = row(&[("id", 1.0.into()), ("title", "merged".into())]);
        let event = remote(update(&[("id", 1.0.into())]), Some(5)).with_event_id("x");
        let plan = Plan::resolve(event, 1.0.into(), &[], Some(Decision::Merge(data.clone())));
        assert!(plan.delete_pending && plan.needs_push);
        assert_eq!(plan.append, Some(Op::Update(data.clone())));
        assert_eq!(
            plan.apply,
            Some(remote(Op::Update(data.clone()), Some(5)).with_event_id("x"))
        );
        assert_eq!(plan.store_rev, Some(5));

        // A merge over a remote delete recreates the record, with no revision on the event.
        let deleted = remote(Op::Delete(1.0.into()), Some(6));
        let plan = Plan::resolve(
            deleted,
            1.0.into(),
            &[],
            Some(Decision::Merge(data.clone())),
        );
        assert_eq!(plan.append, Some(Op::Create(data.clone())));
        assert_eq!(
            plan.apply,
            Some(Event::new("todos", Op::Create(data.clone())))
        );

        assert_eq!(plan.store_rev, Some(6));

        // A remote create keeps its type; the pushed write is an update.
        let created = remote(Op::Create(row(&[("id", 1.0.into())])), Some(7));
        let plan = Plan::resolve(
            created,
            1.0.into(),
            &[],
            Some(Decision::Merge(data.clone())),
        );
        assert_eq!(plan.append, Some(Op::Update(data.clone())));
        assert_eq!(plan.apply, Some(remote(Op::Create(data), Some(7))));
    }

    #[test]
    fn replays_creates_updates_and_deletes() {
        let base = || remote(update(&[("id", 1.0.into()), ("a", 1.0.into())]), Some(2));
        let key = || Value::from(1.0);
        // Pending delete: the record ends deleted.
        let deleted = replay_pending(base(), key(), &[Op::Delete(key())]);
        assert_eq!(deleted, remote(Op::Delete(key()), Some(2)));
        // Delete then create brings it back.
        let created = replay_pending(
            base(),
            key(),
            &[Op::Delete(key()), Op::Create(row(&[("id", 1.0.into())]))],
        );
        assert_eq!(created, remote(update(&[("id", 1.0.into())]), Some(2)));
        // A remote create is replayed over like an update.
        let fresh = remote(Op::Create(row(&[("id", 1.0.into())])), Some(4));
        assert_eq!(
            replay_pending(fresh, key(), &[update(&[("a", 2.0.into())])]),
            remote(update(&[("id", 1.0.into()), ("a", 2.0.into())]), Some(4))
        );
        // An update after a remote delete has nothing to merge into.
        let gone = remote(Op::Delete(key()), Some(3));
        assert_eq!(
            replay_pending(gone.clone(), key(), &[update(&[("a", 2.0.into())])]),
            gone
        );
    }

    #[test]
    fn spread_ignores_non_objects() {
        let object = row(&[("a", 1.0.into())]);
        assert_eq!(spread(&object, &Value::Null), object);
        assert_eq!(spread(&Value::Null, &object), object);
        assert_eq!(spread(&Value::Null, &Value::Null), row(&[]));
    }

    #[test]
    fn acknowledgements_raise_revisions() {
        assert_eq!(acknowledged_rev(Some(4), 3), Some(4));
        assert_eq!(acknowledged_rev(Some(3), 3), None);
        assert_eq!(acknowledged_rev(None, 3), None);
        assert!(applies_skipped(None, 9));
        assert!(applies_skipped(Some(4), 3));
        assert!(!applies_skipped(Some(3), 3));
    }

    #[test]
    fn numbers_each_record_from_its_stored_revision() {
        let mut numbering = Numbering::new();
        assert!(!numbering.knows("a"));
        assert_eq!(numbering.next("a", Some(4)), 5);
        assert!(numbering.knows("a"));
        assert_eq!(numbering.next("a", None), 6);
        assert_eq!(numbering.next("b", None), 1);
    }
}
