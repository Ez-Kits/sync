//! Two devices on the shared core converge through an in-process server that follows the
//! Durable Object's rules (a write must carry the stored `rev` + 1, or it is a conflict).

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use ezsync::{CollectionConfig, Mutation, SqliteExecutor, SystemHost};
use ezsync_core::protocol::*;
use ezsync_core::{Engine, Transport};
use serde_json::{json, Value};

#[derive(Default)]
struct ServerState {
    seq: u64,
    /// (collection, id) -> (rev, seq, deleted, row)
    records: BTreeMap<(String, String), (u64, u64, bool, Row)>,
}

#[derive(Clone, Default)]
struct FakeServer(Rc<RefCell<ServerState>>);

impl Transport for FakeServer {
    async fn push(&self, request: PushRequest) -> ezsync::Result<PushReply> {
        let mut s = self.0.borrow_mut();
        let conflicts: Vec<ConflictRecord> = request
            .events
            .iter()
            .filter_map(|e| {
                let stored = s.records.get(&(e.collection.clone(), e.id.clone()));
                let rev = stored.map(|r| r.0).unwrap_or(0);
                (e.rev != rev + 1).then(|| ConflictRecord {
                    collection: e.collection.clone(),
                    id: e.id.clone(),
                    rev,
                    data: stored.filter(|r| !r.2).map(|r| r.3.clone()),
                    deleted: stored.map(|r| r.2).unwrap_or(true),
                })
            })
            .collect();
        if !conflicts.is_empty() {
            return Ok(PushReply::Failed {
                ok: False,
                reason: PushFailure::Conflict { records: conflicts },
            });
        }
        let mut applied = vec![];
        for e in request.events {
            s.seq += 1;
            let seq = s.seq;
            let key = (e.collection.clone(), e.id.clone());
            let mut row = s.records.get(&key).map(|r| r.3.clone()).unwrap_or_default();
            if e.kind == EventType::Create {
                row.clear();
            }
            row.extend(e.data.clone().unwrap_or_default());
            s.records
                .insert(key, (e.rev, seq, e.kind == EventType::Delete, row));
            applied.push(AppliedEvent {
                event_id: e.event_id,
                rev: e.rev,
            });
        }
        Ok(PushReply::Applied { ok: True, applied })
    }

    async fn pull(&self, request: PullRequest) -> ezsync::Result<PullReply> {
        let s = self.0.borrow();
        let mut changes: Vec<Change> = s
            .records
            .iter()
            .filter(|((c, _), r)| {
                request
                    .checkpoints
                    .get(c)
                    .copied()
                    .flatten()
                    .map_or(true, |cp| r.1 > cp)
            })
            .map(|((c, id), r)| Change {
                collection: c.clone(),
                id: id.clone(),
                seq: r.1,
                rev: r.0,
                deleted: r.2,
                data: (!r.2).then(|| r.3.clone()),
            })
            .collect();
        changes.sort_by_key(|c| c.seq);
        let checkpoints = changes
            .iter()
            .map(|c| (c.collection.clone(), c.seq))
            .collect();
        Ok(PullReply {
            changes,
            checkpoints,
            has_more: false,
        })
    }
}

type Device = Engine<SqliteExecutor, FakeServer, SystemHost>;

fn device(server: &FakeServer) -> (Device, Rc<rusqlite::Connection>) {
    let conn = Rc::new(rusqlite::Connection::open_in_memory().unwrap());
    conn.execute_batch("CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT, status TEXT)")
        .unwrap();
    let todos = CollectionConfig {
        name: "todos".into(),
        primary_key: "id".into(),
        columns: vec!["id".into(), "title".into(), "status".into()],
    };
    let engine = Engine::new(
        SqliteExecutor::new(conn.clone()),
        server.clone(),
        SystemHost,
        vec![todos],
    );
    (engine, conn)
}

fn rows(conn: &rusqlite::Connection) -> Vec<(String, String, String)> {
    let mut st = conn
        .prepare("SELECT id, title, status FROM todos ORDER BY id")
        .unwrap();
    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

fn obj(v: Value) -> Row {
    v.as_object().unwrap().clone()
}

fn write(d: &Device, m: Mutation) {
    pollster::block_on(d.write(vec![("todos".into(), m)])).unwrap();
}

#[test]
fn two_devices_converge_and_local_writes_win_conflicts() {
    let server = FakeServer::default();
    let (a, a_db) = device(&server);
    let (b, b_db) = device(&server);
    pollster::block_on(async {
        a.initialize().await.unwrap();
        a.initialize().await.unwrap(); // idempotent
        b.initialize().await.unwrap();
    });

    // A writes offline; the row and its outbox event commit together.
    write(
        &a,
        Mutation::Create {
            data: obj(json!({"id": "1", "title": "Buy milk", "status": "open"})),
        },
    );
    assert_eq!(pollster::block_on(a.pending_count()).unwrap(), 1);

    let report = pollster::block_on(a.sync()).unwrap();
    assert_eq!(report.pushed, 1);
    assert_eq!(pollster::block_on(a.pending_count()).unwrap(), 0);

    // B pulls it, then both edit the same record before syncing.
    pollster::block_on(b.sync()).unwrap();
    assert_eq!(rows(&b_db), rows(&a_db));
    write(
        &a,
        Mutation::Update {
            id: json!("1"),
            data: obj(json!({"title": "Buy oat milk"})),
        },
    );
    write(
        &b,
        Mutation::Update {
            id: json!("1"),
            data: obj(json!({"status": "done"})),
        },
    );

    pollster::block_on(a.sync()).unwrap(); // server rev 2
    let report = pollster::block_on(b.sync()).unwrap();
    // B's pull meets rev 2 above its pending write: a conflict; local wins, B pushes rev 3.
    assert_eq!(report.pushed, 1);
    pollster::block_on(a.sync()).unwrap();

    assert_eq!(
        rows(&a_db),
        vec![("1".into(), "Buy oat milk".into(), "done".into())]
    );
    assert_eq!(rows(&b_db), rows(&a_db));

    // Deletes propagate.
    write(&b, Mutation::Delete { id: json!("1") });
    pollster::block_on(b.sync()).unwrap();
    pollster::block_on(a.sync()).unwrap();
    assert!(rows(&a_db).is_empty());
}

#[test]
fn a_device_ignores_the_echo_of_its_own_push() {
    let server = FakeServer::default();
    let (a, a_db) = device(&server);
    pollster::block_on(a.initialize()).unwrap();
    write(
        &a,
        Mutation::Create {
            data: obj(json!({"id": "1", "title": "t", "status": "open"})),
        },
    );
    pollster::block_on(a.push()).unwrap();
    // Edited again before the echo arrives: the echo (rev 1) must not overwrite it.
    write(
        &a,
        Mutation::Update {
            id: json!("1"),
            data: obj(json!({"title": "newer"})),
        },
    );
    pollster::block_on(a.pull()).unwrap();
    assert_eq!(
        rows(&a_db),
        vec![("1".into(), "newer".into(), "open".into())]
    );
    pollster::block_on(a.push()).unwrap();
    assert_eq!(pollster::block_on(a.pending_count()).unwrap(), 0);
}

#[test]
fn opens_tables_written_by_the_typescript_adapters() {
    // The schema version row the TS adapters write: initialize must leave the tables alone.
    let server = FakeServer::default();
    let (a, conn) = device(&server);
    pollster::block_on(a.initialize()).unwrap();
    let version: i64 = conn
        .query_row(
            "SELECT value FROM ez_sync_meta WHERE key = 'schema_version'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(version, ezsync_core::SCHEMA_VERSION);
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ez_sync_%' ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    assert_eq!(
        tables,
        [
            "ez_sync_applied_events",
            "ez_sync_checkpoints",
            "ez_sync_events",
            "ez_sync_meta",
            "ez_sync_revisions",
            "ez_sync_skipped_remote_events"
        ]
    );
}
