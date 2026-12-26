//! Each pulled collection's pull state (`SyncClient.pullState`): whether local data can be
//! shown, whether the backend's current state is applied, and the progress of the pull.

use alloc::string::String;
use alloc::vec::Vec;

/// One collection's pull state.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CollectionPullState {
    /// Local data can be shown: pulled before on this device, previewed, or caught up.
    pub available: bool,
    /// Whether the backend has data for the collection, once known.
    pub has_remote_data: Option<bool>,
    /// The backend's current state is applied.
    pub caught_up: bool,
    /// Changes applied by the current pull.
    pub pulled: u64,
    /// Changes the current pull will apply, when the backend counted them.
    pub total: Option<u64>,
    /// When a pull last committed or caught up, in milliseconds since the epoch.
    pub last_pulled_at: Option<f64>,
}

/// Something that happened to a collection's pull.
#[derive(Clone, Debug, PartialEq)]
pub enum PullEvent {
    /// A pull started.
    Started,
    /// The pull stopped (sync stopped or the connection dropped).
    Stopped,
    /// A batch of `count` changes committed at `at`.
    Committed {
        /// Changes in the batch.
        count: u64,
        /// Commit time, in milliseconds since the epoch.
        at: f64,
    },
    /// A preview was shown; `has_data` when it had rows.
    Previewed {
        /// Whether the preview had rows.
        has_data: bool,
    },
    /// The backend counted the changes to pull.
    Count {
        /// The count.
        total: u64,
    },
    /// The pull caught up at `at`.
    CaughtUp {
        /// Time caught up, in milliseconds since the epoch.
        at: f64,
    },
}

/// The state after `event`; `None` when it does not change.
pub fn reduce(state: &CollectionPullState, event: &PullEvent) -> Option<CollectionPullState> {
    let mut next = state.clone();
    match *event {
        PullEvent::Started => {
            next.caught_up = false;
            next.pulled = 0;
            next.total = None;
        }
        PullEvent::Stopped if !state.caught_up => return None,
        PullEvent::Stopped => next.caught_up = false,
        PullEvent::Committed { count, at } => {
            next.pulled += count;
            next.last_pulled_at = Some(at);
        }
        PullEvent::Previewed { has_data } => {
            next.available = true;
            next.has_remote_data = Some(state.has_remote_data == Some(true) || has_data);
        }
        PullEvent::Count { total } => next.total = Some(total),
        PullEvent::CaughtUp { at } => {
            next.available = true;
            next.caught_up = true;
            next.has_remote_data = Some(state.has_remote_data.unwrap_or(state.pulled > 0));
            next.last_pulled_at = Some(at);
        }
    }
    Some(next)
}

/// Every pulled collection's state, in the order configured. The leader keeps it and copies it
/// to followers; the caller tells observers when a method reports a change.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PullStates(Vec<(String, CollectionPullState)>);

impl PullStates {
    /// The initial state of these collections.
    pub fn new<I: IntoIterator<Item = S>, S: Into<String>>(collections: I) -> PullStates {
        PullStates(
            collections
                .into_iter()
                .map(|name| (name.into(), CollectionPullState::default()))
                .collect(),
        )
    }

    /// Each collection with its state.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &CollectionPullState)> {
        self.0.iter().map(|(name, state)| (name.as_str(), state))
    }

    /// The state of `collection`, if it is pulled.
    pub fn get(&self, collection: &str) -> Option<&CollectionPullState> {
        self.0
            .iter()
            .find(|(name, _)| name == collection)
            .map(|(_, state)| state)
    }

    fn get_mut(&mut self, collection: &str) -> Option<&mut CollectionPullState> {
        self.0
            .iter_mut()
            .find(|(name, _)| name == collection)
            .map(|(_, state)| state)
    }

    /// Apply an event of `collection`. Resolves whether the state changed; events of
    /// collections not pulled here are ignored.
    pub fn apply(&mut self, collection: &str, event: &PullEvent) -> bool {
        let Some(state) = self.get_mut(collection) else {
            return false;
        };
        match reduce(state, event) {
            Some(next) if next != *state => {
                *state = next;
                true
            }
            _ => false,
        }
    }

    /// Collections pulled before on this device: their local data can be shown. Resolves
    /// whether any state changed.
    pub fn mark_checkpointed(&mut self, collections: &[&str]) -> bool {
        let mut changed = false;
        for name in collections {
            let Some(state) = self.get_mut(name) else {
                continue;
            };
            if state.available {
                continue;
            }
            state.available = true;
            state.has_remote_data.get_or_insert(true);
            changed = true;
        }
        changed
    }

    /// Take the leader's state; collections this context does not pull are ignored.
    pub fn replace(&mut self, leader: &PullStates) {
        for (name, state) in &mut self.0 {
            if let Some(theirs) = leader.get(name) {
                *state = theirs.clone();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pull_runs_to_caught_up() {
        let mut states = PullStates::new(["todos"]);
        assert!(!states.apply("todos", &PullEvent::Stopped));
        assert!(states.apply("todos", &PullEvent::Count { total: 3 }));
        assert!(states.apply("todos", &PullEvent::Committed { count: 2, at: 10.0 }));
        assert!(states.apply("todos", &PullEvent::CaughtUp { at: 11.0 }));
        assert_eq!(
            states.get("todos"),
            Some(&CollectionPullState {
                available: true,
                has_remote_data: Some(true),
                caught_up: true,
                pulled: 2,
                total: Some(3),
                last_pulled_at: Some(11.0),
            })
        );
        assert!(states.apply("todos", &PullEvent::Stopped));
        assert!(!states.get("todos").unwrap().caught_up);
        assert!(states.apply("todos", &PullEvent::Started));
        assert_eq!(
            states.get("todos").map(|s| (s.pulled, s.total)),
            Some((0, None))
        );
        // A second start changes nothing.
        assert!(!states.apply("todos", &PullEvent::Started));
        assert!(!states.apply("other", &PullEvent::Started));
    }

    #[test]
    fn remote_data_is_known_from_previews_or_the_first_catch_up() {
        let mut states = PullStates::new(["a", "b"]);
        states.apply("a", &PullEvent::CaughtUp { at: 1.0 });
        assert_eq!(states.get("a").unwrap().has_remote_data, Some(false));
        states.apply("b", &PullEvent::Previewed { has_data: true });
        states.apply("b", &PullEvent::Previewed { has_data: false });
        assert_eq!(states.get("b").unwrap().has_remote_data, Some(true));
        states.apply("b", &PullEvent::CaughtUp { at: 1.0 });
        assert_eq!(states.get("b").unwrap().has_remote_data, Some(true));
    }

    #[test]
    fn checkpointed_collections_are_available() {
        let mut states = PullStates::new(["a", "b"]);
        assert!(states.mark_checkpointed(&["a", "missing"]));
        assert_eq!(
            states.get("a").map(|s| (s.available, s.has_remote_data)),
            Some((true, Some(true)))
        );
        assert!(!states.mark_checkpointed(&["a"]));
        assert_eq!(
            states.iter().map(|(name, _)| name).collect::<Vec<_>>(),
            ["a", "b"]
        );
    }

    #[test]
    fn followers_take_the_leaders_state() {
        let mut leader = PullStates::new(["a", "c"]);
        leader.apply("a", &PullEvent::Count { total: 1 });
        let mut follower = PullStates::new(["a", "b"]);
        follower.replace(&leader);
        assert_eq!(follower.get("a"), leader.get("a"));
        assert_eq!(follower.get("b"), Some(&CollectionPullState::default()));
        assert_eq!(follower.get("c"), None);
    }
}
