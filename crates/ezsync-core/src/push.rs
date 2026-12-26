//! Push planning: parked writes (ADR-10), their retry backoff and probe, and the halving that
//! narrows a refused batch down to the writes refused on their own. The caller does the pushing
//! and the timers.

use alloc::string::String;
use alloc::vec::Vec;

use crate::event::Event;

/// The first retry delay of a queue's parked writes, in milliseconds.
pub const FIRST_RETRY_MS: u32 = 5_000;
/// The longest retry delay, in milliseconds.
pub const MAX_RETRY_MS: u32 = 60_000;

/// A write the provider refused on its own: it stays in the outbox, left out of pushes with
/// every later write of its record.
#[derive(Clone, Debug, PartialEq)]
pub struct Parked {
    /// The outbox event id.
    pub event_id: String,
    /// The push queue it belongs to.
    pub queue: String,
    /// Its record (a record key string).
    pub record: String,
    /// The event as pushed, for the app's report and a discard.
    pub event: Event,
}

/// Every parked write, in the order parked, with each queue's retry state. Kept in memory: a
/// reload or a new leader pushes them again, which is safe since nothing was written for them.
#[derive(Debug, Default)]
pub struct ParkedWrites {
    parked: Vec<Parked>,
    /// Event ids already reported, so a retry is not reported again.
    reported: Vec<String>,
    queues: Vec<QueueRetry>,
}

#[derive(Debug)]
struct QueueRetry {
    queue: String,
    due: bool,
    next_delay_ms: Option<u32>,
    last_probe: Option<String>,
}

impl ParkedWrites {
    /// Nothing parked.
    pub fn new() -> ParkedWrites {
        ParkedWrites::default()
    }

    /// The parked event ids, in the order parked.
    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.parked.iter().map(|parked| parked.event_id.as_str())
    }

    /// Whether `event_id` is parked.
    pub fn has(&self, event_id: &str) -> bool {
        self.get(event_id).is_some()
    }

    /// The parked write `event_id`.
    pub fn get(&self, event_id: &str) -> Option<&Parked> {
        self.parked
            .iter()
            .find(|parked| parked.event_id == event_id)
    }

    /// Park a write. Resolves whether to report it: the first time it is parked only.
    pub fn park(&mut self, parked: Parked) -> bool {
        let first = !self.reported.contains(&parked.event_id);
        if first {
            self.reported.push(parked.event_id.clone());
        }
        if !self.has(&parked.event_id) {
            self.parked.push(parked);
        }
        first
    }

    /// Forget a write that left the outbox.
    pub fn forget(&mut self, event_id: &str) {
        self.parked.retain(|parked| parked.event_id != event_id);
        self.reported.retain(|id| id != event_id);
    }

    /// Forget a queue's writes that are no longer pending. Resolves whether any were.
    pub fn forget_absent(&mut self, queue: &str, pending: &[&str]) -> bool {
        let gone: Vec<String> = self
            .parked
            .iter()
            .filter(|parked| parked.queue == queue && !pending.contains(&parked.event_id.as_str()))
            .map(|parked| parked.event_id.clone())
            .collect();
        gone.iter().for_each(|id| self.forget(id));
        !gone.is_empty()
    }

    /// Forget every write of these records (a conflict decided them).
    pub fn forget_records(&mut self, records: &[&str]) {
        let gone: Vec<String> = self
            .parked
            .iter()
            .filter(|parked| records.contains(&parked.record.as_str()))
            .map(|parked| parked.event_id.clone())
            .collect();
        gone.iter().for_each(|id| self.forget(id));
    }

    /// Whether another write of `record` is parked, so `event_id` must wait behind it.
    pub fn is_held(&self, record: &str, event_id: &str) -> bool {
        self.parked
            .iter()
            .any(|parked| parked.record == record && parked.event_id != event_id)
    }

    /// Whether `queue` has parked writes.
    pub fn has_queue(&self, queue: &str) -> bool {
        self.parked.iter().any(|parked| parked.queue == queue)
    }

    /// The parked writes of `queue` among `pending` ids, in their order.
    pub fn parked_among<'a>(&self, pending: &[&'a str]) -> Vec<&'a str> {
        pending.iter().copied().filter(|id| self.has(id)).collect()
    }

    fn retry(&mut self, queue: &str) -> &mut QueueRetry {
        let index = match self.queues.iter().position(|retry| retry.queue == queue) {
            Some(index) => index,
            None => {
                self.queues.push(QueueRetry {
                    queue: queue.into(),
                    due: false,
                    next_delay_ms: None,
                    last_probe: None,
                });
                self.queues.len() - 1
            }
        };
        &mut self.queues[index]
    }

    fn retry_state(&self, queue: &str) -> Option<&QueueRetry> {
        self.queues.iter().find(|retry| retry.queue == queue)
    }

    /// Start the queue's next push with its parked writes.
    pub fn retry_on_next_push(&mut self, queue: &str) {
        self.retry(queue).due = true;
    }

    /// Whether the queue's next push retries its parked writes.
    pub fn is_retry_due(&self, queue: &str) -> bool {
        self.retry_state(queue).is_some_and(|retry| retry.due)
    }

    /// The retry has run.
    pub fn clear_retry_due(&mut self, queue: &str) {
        self.retry(queue).due = false;
    }

    /// The write to probe a retry with, among the queue's parked `ids` in outbox order: the one
    /// after the previous retry's probe ([`ParkedWrites::set_probe`]), wrapping around,
    /// starting with the oldest. `None` when `ids` is empty.
    pub fn probe<'a>(&self, queue: &str, ids: &[&'a str]) -> Option<&'a str> {
        let last = self
            .retry_state(queue)
            .and_then(|retry| retry.last_probe.as_deref());
        let previous = last.and_then(|last| ids.iter().position(|id| *id == last));
        ids.get(previous.map_or(0, |index| (index + 1) % ids.len()))
            .copied()
    }

    /// Record the probe a retry pushed, once pushed: a failed push retries the same one.
    pub fn set_probe(&mut self, queue: &str, event_id: &str) {
        self.retry(queue).last_probe = Some(event_id.into());
    }

    /// The queue has nothing parked any more: its next refusal starts a fresh backoff.
    pub fn reset_retries(&mut self, queue: &str) {
        self.queues
            .retain(|retry| retry.queue != queue || retry.due);
        if let Some(retry) = self.queues.iter_mut().find(|retry| retry.queue == queue) {
            retry.next_delay_ms = None;
            retry.last_probe = None;
        }
    }

    /// The delay before the queue's next retry: 5 s, doubling up to 60 s.
    pub fn next_retry_delay(&mut self, queue: &str) -> u32 {
        let retry = self.retry(queue);
        let delay = retry.next_delay_ms.unwrap_or(FIRST_RETRY_MS);
        retry.next_delay_ms = Some((delay * 2).min(MAX_RETRY_MS));
        delay
    }
}

/// Where a refused batch of `len` writes splits: the first half takes the extra one.
pub fn split_point(len: usize) -> usize {
    len.div_ceil(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parked(event_id: &str, queue: &str, record: &str) -> Parked {
        Parked {
            event_id: event_id.into(),
            queue: queue.into(),
            record: record.into(),
            event: Event::new("todos", crate::event::Op::Delete(crate::value::Value::Null)),
        }
    }

    impl ParkedWrites {
        fn next_probe<'a>(&mut self, queue: &str, ids: &[&'a str]) -> Option<&'a str> {
            let probe = self.probe(queue, ids)?;
            self.set_probe(queue, probe);
            Some(probe)
        }
    }

    #[test]
    fn parks_and_reports_once() {
        let mut writes = ParkedWrites::new();
        assert!(writes.park(parked("e1", "q", "r1")));
        assert!(!writes.park(parked("e1", "q", "r1")));
        assert!(writes.park(parked("e2", "q", "r2")));
        assert_eq!(writes.ids().collect::<Vec<_>>(), ["e1", "e2"]);
        assert_eq!(writes.get("e2").map(|p| p.record.as_str()), Some("r2"));
        writes.forget("e1");
        assert!(!writes.has("e1"));
        // Forgotten writes are reported again if parked again.
        assert!(writes.park(parked("e1", "q", "r1")));
    }

    #[test]
    fn holds_later_writes_of_a_parked_record() {
        let mut writes = ParkedWrites::new();
        writes.park(parked("e1", "q", "r1"));
        assert!(writes.is_held("r1", "e2"));
        assert!(!writes.is_held("r1", "e1"));
        assert!(!writes.is_held("r2", "e3"));
        assert!(writes.has_queue("q") && !writes.has_queue("other"));
        assert_eq!(writes.parked_among(&["e0", "e1", "e2"]), ["e1"]);
    }

    #[test]
    fn forgets_writes_that_left_the_outbox() {
        let mut writes = ParkedWrites::new();
        writes.park(parked("e1", "q", "r1"));
        writes.park(parked("e2", "q", "r2"));
        writes.park(parked("e3", "other", "r3"));
        assert!(!writes.forget_absent("q", &["e1", "e2"]));
        assert!(writes.forget_absent("q", &["e2"]));
        assert_eq!(writes.ids().collect::<Vec<_>>(), ["e2", "e3"]);
        writes.forget_records(&["r3", "r9"]);
        assert_eq!(writes.ids().collect::<Vec<_>>(), ["e2"]);
    }

    #[test]
    fn retries_are_due_per_queue() {
        let mut writes = ParkedWrites::new();
        assert!(!writes.is_retry_due("q"));
        writes.retry_on_next_push("q");
        assert!(writes.is_retry_due("q") && !writes.is_retry_due("other"));
        writes.clear_retry_due("q");
        assert!(!writes.is_retry_due("q"));
    }

    #[test]
    fn probes_rotate_through_parked_writes() {
        let mut writes = ParkedWrites::new();
        assert_eq!(writes.next_probe("q", &[]), None);
        assert_eq!(writes.next_probe("q", &["a", "b", "c"]), Some("a"));
        assert_eq!(writes.next_probe("q", &["a", "b", "c"]), Some("b"));
        assert_eq!(writes.next_probe("q", &["a", "b", "c"]), Some("c"));
        assert_eq!(writes.next_probe("q", &["a", "b", "c"]), Some("a"));
        // The previous probe left: start again from the oldest.
        assert_eq!(writes.next_probe("q", &["b", "c"]), Some("b"));
        assert_eq!(writes.next_probe("other", &["x"]), Some("x"));
    }

    #[test]
    fn backoff_doubles_and_resets() {
        let mut writes = ParkedWrites::new();
        let delays: Vec<u32> = (0..6).map(|_| writes.next_retry_delay("q")).collect();
        assert_eq!(delays, [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
        writes.next_probe("q", &["a"]);
        writes.reset_retries("q");
        assert_eq!(writes.next_retry_delay("q"), 5_000);
        assert_eq!(writes.next_probe("q", &["b", "a"]), Some("b"));
        // A due retry survives the reset; only its backoff and probe start over.
        writes.next_retry_delay("q");
        writes.next_probe("q", &["b", "a"]);
        writes.retry_on_next_push("q");
        writes.reset_retries("q");
        assert!(writes.is_retry_due("q"));
        assert_eq!(writes.next_retry_delay("q"), 5_000);
        assert_eq!(writes.next_probe("q", &["b", "a"]), Some("b"));
    }

    #[test]
    fn halves_put_the_extra_write_first() {
        assert_eq!([2, 3, 4, 5].map(split_point), [1, 2, 2, 3]);
    }
}
