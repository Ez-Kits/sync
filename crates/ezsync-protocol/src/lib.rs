//! The messages a device and the sync server exchange. Field names and shapes mirror
//! `packages/sync-durable-object/src/protocol.ts`, so the TypeScript server can answer a
//! Rust client unchanged. (The proof of concept carries pulls over HTTP instead of the
//! WebSocket the real server uses; the message bodies are the same.)

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A row as stored in the app's table, without `rev`, which travels next to it.
pub type Row = serde_json::Map<String, Value>;

/// Per collection, the last `seq` the device applied; `None` before the first pull.
pub type Checkpoints = BTreeMap<String, Option<u64>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EventType {
    Create,
    Update,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushEvent {
    pub event_id: String,
    pub collection: String,
    #[serde(rename = "type")]
    pub kind: EventType,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Row>,
    /// The record's new revision: the stored `rev` + 1.
    pub rev: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    pub events: Vec<PushEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedEvent {
    pub event_id: String,
    pub rev: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConflictRecord {
    pub collection: String,
    pub id: String,
    pub rev: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Row>,
    pub deleted: bool,
}

/// `{ ok: true, applied }` or `{ ok: false, reason, ... }`, as in the TypeScript protocol.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PushReply {
    Applied {
        ok: True,
        applied: Vec<AppliedEvent>,
    },
    Failed {
        ok: False,
        #[serde(flatten)]
        reason: PushFailure,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "reason", rename_all = "lowercase")]
pub enum PushFailure {
    Conflict { records: Vec<ConflictRecord> },
    Rejected { index: usize, code: String },
    Unauthenticated,
}

/// The literal `true` of a successful reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "bool", into = "bool")]
pub struct True;
/// The literal `false` of a failed reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "bool", into = "bool")]
pub struct False;

impl TryFrom<bool> for True {
    type Error = &'static str;
    fn try_from(v: bool) -> Result<Self, Self::Error> {
        if v {
            Ok(True)
        } else {
            Err("expected true")
        }
    }
}
impl From<True> for bool {
    fn from(_: True) -> bool {
        true
    }
}
impl TryFrom<bool> for False {
    type Error = &'static str;
    fn try_from(v: bool) -> Result<Self, Self::Error> {
        if v {
            Err("expected false")
        } else {
            Ok(False)
        }
    }
}
impl From<False> for bool {
    fn from(_: False) -> bool {
        false
    }
}

/// A pulled change. `data` is the full row; absent when `deleted`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Change {
    pub collection: String,
    pub id: String,
    pub seq: u64,
    pub rev: u64,
    pub deleted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Row>,
}

/// The body of the `pull` client message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PullRequest {
    pub checkpoints: Checkpoints,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

/// The body of the `changes` server message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullReply {
    pub changes: Vec<Change>,
    pub checkpoints: BTreeMap<String, u64>,
    pub has_more: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn push_replies_match_the_typescript_shapes() {
        let ok: PushReply =
            serde_json::from_str(r#"{"ok":true,"applied":[{"eventId":"e1","rev":2}]}"#).unwrap();
        assert!(matches!(ok, PushReply::Applied { .. }));
        let conflict: PushReply = serde_json::from_str(
            r#"{"ok":false,"reason":"conflict","records":[{"collection":"todos","id":"a","rev":3,"deleted":true}]}"#,
        )
        .unwrap();
        assert!(matches!(
            conflict,
            PushReply::Failed {
                reason: PushFailure::Conflict { .. },
                ..
            }
        ));
        let rejected: PushReply = serde_json::from_str(
            r#"{"ok":false,"reason":"rejected","index":0,"code":"permission-denied"}"#,
        )
        .unwrap();
        assert!(matches!(
            rejected,
            PushReply::Failed {
                reason: PushFailure::Rejected { index: 0, .. },
                ..
            }
        ));
        assert_eq!(
            serde_json::to_string(&ok).unwrap(),
            r#"{"ok":true,"applied":[{"eventId":"e1","rev":2}]}"#
        );
    }
}
