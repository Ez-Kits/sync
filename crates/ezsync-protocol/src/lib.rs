//! The messages a device and the EzSync Durable Object exchange.
//!
//! Field names and shapes mirror `packages/sync-durable-object/src/protocol.ts`, so the
//! TypeScript server answers a Rust client unchanged. The fixtures in `tests/fixtures.rs` are
//! JSON written by hand from that file; when the TypeScript protocol changes, they change too.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// WebSocket subprotocol. The first token rides next to it.
pub const SUBPROTOCOL: &str = "ezsync";
/// Close code when the token expired and no `auth` message refreshed it. Temporary.
pub const CLOSE_UNAUTHENTICATED: u16 = 4001;
/// Close code when the scope was deleted. Permanent.
pub const CLOSE_SCOPE_DELETED: u16 = 4410;
/// Keep-alive the client sends while the socket is open.
pub const PING: &str = "ping";
/// The server's answer to [`PING`].
pub const PONG: &str = "pong";

/// A row as stored in the app's table, without `rev`, which travels next to it.
pub type Row = serde_json::Map<String, Value>;

/// Per collection, the last `seq` the device applied; `None` before the first pull.
pub type Checkpoints = BTreeMap<String, Option<u64>>;

/// A record's id: the key as a string, or for a composite key, the JSON array of its values.
pub type RecordId = String;

/// The kind of a pushed event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EventType {
    /// A new record (or a whole replacement).
    Create,
    /// Some fields of a record.
    Update,
    /// The record is deleted.
    Delete,
}

/// One event of a push.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushEvent {
    /// Names the event in the reply and in logs.
    pub event_id: String,
    /// The collection written.
    pub collection: String,
    /// `create`, `update` or `delete`.
    #[serde(rename = "type")]
    pub kind: EventType,
    /// The record written.
    pub id: RecordId,
    /// The whole row for a create, the changed fields for an update. Absent on a delete.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Row>,
    /// The record's new revision: the stored `rev` + 1.
    pub rev: u64,
    /// When the record was deleted, on a delete.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<u64>,
}

/// A push. All events apply in one transaction, or none do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    /// Matches a socket reply.
    pub request_id: String,
    /// The device's id. A resend of the device's own last write is answered as applied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    /// The events, in outbox order.
    pub events: Vec<PushEvent>,
}

/// An event the server applied, with the revision it stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedEvent {
    /// The pushed event's id.
    pub event_id: String,
    /// The record's revision after it.
    pub rev: u64,
}

/// The server's state of a record whose pushed `rev` didn't follow the stored one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConflictRecord {
    /// The record's collection.
    pub collection: String,
    /// The record.
    pub id: RecordId,
    /// Its revision on the server.
    pub rev: u64,
    /// The current row; absent when `deleted`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Row>,
    /// Whether the record is deleted on the server.
    pub deleted: bool,
}

/// The server's answer to a push.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "RawPushReply", into = "RawPushReply")]
pub enum PushReply {
    /// Every event was applied.
    Applied(Vec<AppliedEvent>),
    /// Some records are at another revision; nothing was applied.
    Conflict(Vec<ConflictRecord>),
    /// The event at `index` is refused for good; nothing was applied.
    Rejected {
        /// The refused event's position in `events`.
        index: usize,
        /// Why, as the server names it (`permission-denied`, `invalid-argument`, ...).
        code: String,
    },
    /// The token expired. Temporary: retry with a fresh token.
    Unauthenticated,
}

#[derive(Serialize, Deserialize)]
struct RawPushReply {
    ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    applied: Option<Vec<AppliedEvent>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    records: Option<Vec<ConflictRecord>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    code: Option<String>,
}

impl TryFrom<RawPushReply> for PushReply {
    type Error = String;
    fn try_from(raw: RawPushReply) -> Result<Self, String> {
        match (raw.ok, raw.reason.as_deref()) {
            (true, _) => Ok(PushReply::Applied(raw.applied.unwrap_or_default())),
            (false, Some("conflict")) => Ok(PushReply::Conflict(raw.records.unwrap_or_default())),
            (false, Some("rejected")) => Ok(PushReply::Rejected {
                index: raw.index.ok_or("a rejection needs an index")?,
                code: raw.code.unwrap_or_default(),
            }),
            (false, Some("unauthenticated")) => Ok(PushReply::Unauthenticated),
            (false, other) => Err(format!("unknown push failure {other:?}")),
        }
    }
}

impl From<PushReply> for RawPushReply {
    fn from(reply: PushReply) -> Self {
        let mut raw = RawPushReply {
            ok: false,
            applied: None,
            reason: None,
            records: None,
            index: None,
            code: None,
        };
        match reply {
            PushReply::Applied(applied) => {
                raw.ok = true;
                raw.applied = Some(applied);
            }
            PushReply::Conflict(records) => {
                raw.reason = Some("conflict".into());
                raw.records = Some(records);
            }
            PushReply::Rejected { index, code } => {
                raw.reason = Some("rejected".into());
                raw.index = Some(index);
                raw.code = Some(code);
            }
            PushReply::Unauthenticated => raw.reason = Some("unauthenticated".into()),
        }
        raw
    }
}

/// A pulled change. `data` is the full row; absent when `deleted`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Change {
    /// The record's collection.
    pub collection: String,
    /// The record.
    pub id: RecordId,
    /// Its position in the server's log.
    pub seq: u64,
    /// Its revision.
    pub rev: u64,
    /// Whether the record is deleted.
    pub deleted: bool,
    /// The full row, when not deleted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Row>,
}

/// How a preview picks its rows for one collection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreviewSort {
    /// The column to sort by.
    pub column: String,
    /// `asc` or `desc`.
    pub direction: SortDirection,
}

/// A sort direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortDirection {
    /// Ascending.
    Asc,
    /// Descending.
    Desc,
}

/// What the device sends over the socket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ClientMessage {
    /// Ask for the next page after `checkpoints`.
    Pull {
        /// Where the device is.
        checkpoints: Checkpoints,
        /// The page size.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<u32>,
        /// Ask for a `count` per collection first.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        count: Option<bool>,
    },
    /// Ask for up to `limit` rows of each listed collection, with no checkpoint.
    Preview {
        /// The collections, with their sort (`None`: newest first).
        collections: BTreeMap<String, Option<PreviewSort>>,
        /// Rows per collection.
        limit: u32,
    },
    /// Refresh the token on the open socket.
    Auth {
        /// The new token.
        token: String,
    },
    /// A push over the open, authenticated socket.
    Push(PushRequest),
}

/// What the server sends over the socket.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ServerMessage {
    /// A page, or once caught up, the changes of a later commit.
    #[serde(rename_all = "camelCase")]
    Changes {
        /// The changes, in `seq` order.
        changes: Vec<Change>,
        /// The new position of each collection in `changes`.
        checkpoints: BTreeMap<String, u64>,
        /// Pull again for the next page.
        has_more: bool,
    },
    /// Sent after the last page; the socket is live from here on.
    CaughtUp,
    /// A commit too large for one message: pull from the checkpoints.
    Poke,
    /// The number of changes after the checkpoint, before the first page.
    Count {
        /// The collection counted.
        collection: String,
        /// How many changes.
        total: u64,
    },
    /// The reply to a socket push.
    #[serde(rename_all = "camelCase")]
    PushResult {
        /// The push's `requestId`.
        request_id: String,
        /// The answer.
        reply: PushReply,
    },
    /// The reply to a preview.
    Preview {
        /// The rows, as changes.
        changes: Vec<Change>,
    },
    /// The token expired: send `auth`.
    Unauthenticated,
    /// The checkpoints are too old to pull from.
    ResetRequired,
}
