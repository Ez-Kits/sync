//! The conformance suite: scenario files, in `scenarios/`, that describe how a sync core
//! behaves, and their Rust model.
//!
//! A scenario sets up one collection, `todos`, keyed by a numeric `id`, with rows, an outbox,
//! stored revisions and a checkpoint. It then runs steps (local writes, pulled batches,
//! pushes against a scripted server, ...) and checks the state with `expect` steps. The
//! TypeScript core runs every scenario in `packages/client-core/tests/conformance.test.ts`;
//! the Rust core runs them from its own tests. A behaviour change shows up as a scenario that
//! has to be edited on purpose.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A row of `todos`: a JSON object with a numeric `id`.
pub type Row = serde_json::Map<String, Value>;

/// One scenario file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scenario {
    /// Same as the file name, without `.json`.
    pub name: String,
    /// What the scenario shows, in one or two sentences.
    pub description: String,
    /// The `architecture.md` decisions it pins down.
    pub adr: Vec<u32>,
    /// Where the sync adapter is configured. Both, unless the scenario only holds for one.
    #[serde(default = "Scope::both")]
    pub scopes: Vec<Scope>,
    /// Whether the adapter keeps revisions on `todos` (ADR-20).
    #[serde(default)]
    pub revisioned: bool,
    /// The app's conflict resolver; none means local writes win.
    #[serde(default)]
    pub resolver: Option<Resolver>,
    /// How the scripted server answers pushes.
    #[serde(default)]
    pub server: Server,
    /// The state before the first step.
    #[serde(default)]
    pub given: Given,
    /// What happens, in order.
    pub steps: Vec<Step>,
}

/// Where the sync adapter is configured.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    /// One adapter on the client, for every collection.
    Global,
    /// An adapter on the `todos` collection itself.
    Collection,
}

impl Scope {
    fn both() -> Vec<Scope> {
        vec![Scope::Global, Scope::Collection]
    }
}

/// The app's conflict resolver.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", deny_unknown_fields)]
pub enum Resolver {
    /// Keep the local writes.
    Local,
    /// Take the remote change and discard the local writes.
    Remote,
    /// Fail the pulled batch.
    Throw,
    /// Store and push this row instead.
    Data(Row),
}

/// How the scripted server answers a push.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Server {
    /// Event ids the server always refuses for good (`PushRejectedError`). A push holding any
    /// of them writes nothing.
    #[serde(default)]
    pub rejects: Vec<String>,
    /// Event id → the server's state of its record, answered once as a `PushConflictError` to
    /// the first push holding that event.
    #[serde(default)]
    pub conflicts: BTreeMap<String, Vec<RemoteChange>>,
}

/// The state before the first step.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Given {
    /// Rows of `todos`, by record id.
    #[serde(default)]
    pub rows: BTreeMap<String, Row>,
    /// Stored revisions, by record id.
    #[serde(default)]
    pub revisions: BTreeMap<String, u64>,
    /// The stored pull checkpoint of `todos`.
    #[serde(default)]
    pub checkpoint: Option<String>,
}

/// A committed local write: its row change and its outbox event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalWrite {
    /// The outbox event's id.
    pub id: String,
    /// `create`, `update` or `delete`.
    #[serde(rename = "type")]
    pub kind: ChangeType,
    /// The record's id, as a string.
    pub record_id: String,
    /// The fields written; absent on a delete.
    #[serde(default)]
    pub data: Option<Row>,
}

/// The kind of a change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeType {
    /// A new record, or a whole replacement.
    Create,
    /// Some fields of a record.
    Update,
    /// The record is gone.
    Delete,
}

/// A change pulled from the server, as an adapter delivers it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoteChange {
    /// `create`, `update` or `delete`.
    #[serde(rename = "type")]
    pub kind: ChangeType,
    /// The row, primary key included; absent on a delete.
    #[serde(default)]
    pub data: Option<Row>,
    /// The record's key on a delete.
    #[serde(default)]
    pub id: Option<Value>,
    /// The record's revision, on revisioned collections.
    #[serde(default)]
    pub rev: Option<u64>,
}

/// One step of a scenario.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Step {
    /// Commit a local write and its outbox event.
    Write(LocalWrite),
    /// Start syncing: open the pull stream and push the outbox; wait until pushes settle.
    Start,
    /// Announce outbox changes and wait until pushes settle.
    Sync,
    /// Deliver one pulled batch on the open stream and wait for it to commit (or fail).
    Pull(Pull),
    /// Change how the server answers from now on.
    Server(Server),
    /// Push parked writes again now (`retryRejectedPushes`) and wait until pushes settle.
    RetryRejected,
    /// Discard a parked write by its event id and wait until pushes settle.
    Discard(String),
    /// Check the state.
    Expect(Box<Expect>),
}

/// One pulled batch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pull {
    /// The changes, in order.
    pub changes: Vec<RemoteChange>,
    /// The checkpoint saved with them.
    pub checkpoint: String,
}

/// What must hold at this point. Fields left out are not checked.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Expect {
    /// Every row of `todos`, by record id.
    #[serde(default)]
    pub rows: Option<BTreeMap<String, Row>>,
    /// The outbox, in commit order, by event id.
    #[serde(default)]
    pub pending: Option<Vec<String>>,
    /// How many events the outbox holds, for events the core created itself.
    #[serde(default)]
    pub pending_count: Option<usize>,
    /// Event ids the server accepted, in the order it accepted them.
    #[serde(default)]
    pub accepted: Option<Vec<String>>,
    /// Event id → the `rev` it carried when the server accepted it.
    #[serde(default)]
    pub accepted_revs: Option<BTreeMap<String, u64>>,
    /// Event ids reported as refused (`onPushRejected`), in order.
    #[serde(default)]
    pub parked: Option<Vec<String>>,
    /// Stored revisions by record id; `null` for none.
    #[serde(default)]
    pub revisions: Option<BTreeMap<String, Option<u64>>>,
    /// The stored pull checkpoint of `todos`; `null` for none.
    #[serde(default, with = "double_option")]
    pub checkpoint: Option<Option<String>>,
    /// How many pull streams were opened so far. A failed batch reopens one after a short
    /// backoff, which a runner waits for.
    #[serde(default)]
    pub streams: Option<usize>,
}

mod double_option {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer>(v: &Option<Option<String>>, s: S) -> Result<S::Ok, S::Error> {
        v.serialize(s)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<Option<String>>, D::Error> {
        Option::<String>::deserialize(d).map(Some)
    }
}

/// The directory holding the scenario files.
pub fn scenarios_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("scenarios")
}

/// Every scenario, sorted by name.
pub fn load_all() -> Result<Vec<Scenario>, String> {
    let mut paths: Vec<PathBuf> = std::fs::read_dir(scenarios_dir())
        .map_err(|e| e.to_string())?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    paths.sort();
    paths
        .iter()
        .map(|path| {
            let text =
                std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
            let scenario: Scenario =
                serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            if scenario.name != stem {
                return Err(format!("{}: name must be {stem:?}", path.display()));
            }
            if !scenario
                .steps
                .iter()
                .any(|step| matches!(step, Step::Expect(_)))
            {
                return Err(format!("{}: has no expect step", path.display()));
            }
            Ok(scenario)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_scenario_parses_and_is_named_after_its_file() {
        let scenarios = load_all().unwrap();
        assert!(scenarios.len() >= 20, "only {} scenarios", scenarios.len());
    }

    #[test]
    fn steps_use_the_documented_json_shapes() {
        let steps: Vec<Step> = serde_json::from_str(
            r#"["start", "sync", "retryRejected", {"discard": "e1"},
                {"write": {"id": "e1", "type": "delete", "recordId": "1"}},
                {"pull": {"changes": [{"type": "delete", "id": 1, "rev": 2}], "checkpoint": "c1"}},
                {"expect": {"checkpoint": null, "revisions": {"1": null}}}]"#,
        )
        .unwrap();
        assert_eq!(steps.len(), 7);
        let Step::Expect(expect) = &steps[6] else {
            panic!("not an expect step")
        };
        assert_eq!(expect.checkpoint, Some(None));
        let resolvers: Vec<Resolver> =
            serde_json::from_str(r#"["local", "remote", "throw", {"data": {"id": 1}}]"#).unwrap();
        assert_eq!(resolvers.len(), 4);
    }
}
