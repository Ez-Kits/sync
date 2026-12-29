//! The bridge as the React Native package uses it: JSON messages both ways.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ezsync_mobile::{Bridge, BridgeListener};
use serde_json::{json, Value};

#[derive(Default)]
struct Messages(Mutex<Vec<Value>>);

impl BridgeListener for Messages {
    fn on_message(&self, message: String) {
        assert!(!message.contains('\n'));
        let message = serde_json::from_str(&message).unwrap();
        self.0.lock().unwrap().push(message);
    }
}

impl Messages {
    /// Waits for a message, and takes it out.
    fn take(&self, found: impl Fn(&Value) -> bool) -> Value {
        for _ in 0..500 {
            let mut messages = self.0.lock().unwrap();
            if let Some(place) = messages.iter().position(&found) {
                return messages.remove(place);
            }
            drop(messages);
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("never came, only {:?}", self.0.lock().unwrap());
    }

    fn reply(&self, id: u64) -> Value {
        self.take(|message| message["type"] == "reply" && message["id"] == id)
    }

    fn ask(&self, kind: &str) -> Value {
        self.take(|message| message["ask"]["kind"] == kind)
    }

    fn event(&self, kind: &str) -> Value {
        self.take(|message| message["event"]["type"] == kind)
    }
}

struct Folder(std::path::PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let name = format!("ezsync-bridge-{name}-{}", std::process::id());
        let folder = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&folder).unwrap();
        Folder(folder)
    }

    fn bridge(&self) -> (Arc<Bridge>, Arc<Messages>) {
        let messages = Arc::new(Messages::default());
        let folder = self.0.to_str().unwrap().to_owned();
        (Bridge::new(folder, messages.clone()).unwrap(), messages)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open(database: Option<&str>, servers: Value, resolves: bool) -> String {
    json!({
        "type": "open", "id": 0, "client": "app", "database": database, "resolves": resolves,
        "collections": [{"name": "todos", "key": ["id"]}, {"name": "items", "key": ["list", "at"]}],
        "servers": servers,
    })
    .to_string()
}

fn call(id: u64, call: Value) -> String {
    json!({"type": "call", "id": id, "client": "app", "call": call}).to_string()
}

fn insert(id: u64, row: Value) -> String {
    let write = json!({"type": "insert", "collection": "todos", "row": row});
    call(id, json!({"method": "write", "writes": [write]}))
}

fn all() -> Value {
    json!({"method": "all", "collection": "todos"})
}

#[test]
fn calls_and_events() {
    let folder = Folder::new("calls");
    let (bridge, messages) = folder.bridge();
    bridge.send(open(None, json!([]), false));
    // Sent before the client is open, and still in order.
    bridge.send(insert(1, json!({"id": "a", "title": "one\ntwo"})));
    bridge.send(call(
        2,
        json!({"method": "write", "writes": [
            {"type": "update", "collection": "todos", "row": {"id": "a", "done": true}},
            {"type": "insert", "collection": "items", "row": {"list": "l", "at": 1}},
        ]}),
    ));
    bridge.send(call(3, all()));
    let key = json!({"list": "l", "at": 1});
    let get = json!({"method": "get", "collection": "items", "key": key});
    bridge.send(call(4, get.clone()));
    bridge.send(call(5, json!({"method": "pendingCount"})));
    let opened = messages.reply(0);
    assert_eq!(opened["value"]["todos"]["available"], false, "{opened}");
    assert_eq!(
        messages.reply(1),
        json!({"type": "reply", "id": 1, "value": null})
    );
    let row = json!({"id": "a", "title": "one\ntwo", "done": true});
    assert_eq!(messages.reply(3)["value"], json!([row]));
    assert_eq!(messages.reply(4)["value"], key);
    assert_eq!(messages.reply(5)["value"], 3);
    let changed = messages.event("localChanges");
    assert_eq!(changed["client"], "app");
    assert_eq!(changed["event"]["changes"][0]["type"], "create");
    assert_eq!(changed["event"]["changes"][0]["recordId"], "a");

    let delete = json!({"type": "delete", "collection": "items", "key": key});
    bridge.send(call(6, json!({"method": "write", "writes": [delete]})));
    bridge.send(call(7, get));
    assert_eq!(messages.reply(7)["value"], Value::Null);
    for (id, method) in [
        (8, "start"),
        (9, "pushNow"),
        (10, "retryRejected"),
        (11, "pause"),
    ] {
        bridge.send(call(id, json!({"method": method})));
        assert_eq!(messages.reply(id).get("error"), None);
    }
    bridge.send(call(12, json!({"method": "rejectedIds"})));
    assert_eq!(messages.reply(12)["value"], json!([]));
    bridge.send(call(13, json!({"method": "discard", "writeId": "none"})));
    assert_eq!(messages.reply(13).get("error"), None);

    // Mistakes are answered too.
    bridge.send(insert(14, json!({"title": "no key"})));
    assert!(messages.reply(14)["error"].is_string());
    bridge.send(call(15, json!({"method": "dance"})));
    assert!(messages.reply(15)["error"]
        .as_str()
        .unwrap()
        .contains("dance"));
    bridge.send("nonsense".into());

    bridge.send(call(16, json!({"method": "close"})));
    bridge.send(call(17, all()));
    bridge.send(call(18, json!({"method": "close"})));
    assert_eq!(messages.reply(16).get("error"), None);
    assert!(messages.reply(17)["error"]
        .as_str()
        .unwrap()
        .contains("closed"));
    assert_eq!(messages.reply(18).get("error"), None);
}

#[test]
fn a_closed_bridge_frees_its_files() {
    let folder = Folder::new("reload");
    let (bridge, messages) = folder.bridge();
    bridge.send(open(Some("app.db"), json!([]), false));
    bridge.send(insert(1, json!({"id": "a"})));
    messages.reply(1);
    bridge.shutdown();
    bridge.shutdown();
    bridge.send(call(2, all()));

    // The JavaScript was reloaded: the same file again, at once.
    let (bridge, messages) = folder.bridge();
    bridge.send(open(Some("app.db"), json!([]), false));
    bridge.send(call(2, all()));
    assert_eq!(messages.reply(0).get("error"), None);
    assert_eq!(messages.reply(2)["value"], json!([{"id": "a"}]));

    // Another client on the file is refused, and so are the calls to it.
    let (second, refused) = folder.bridge();
    second.send(open(Some("app.db"), json!([]), false));
    second.send(call(1, all()));
    assert!(refused.reply(0)["error"]
        .as_str()
        .unwrap()
        .contains("already open"));
    assert!(refused.reply(1)["error"]
        .as_str()
        .unwrap()
        .contains("already open"));
    drop(bridge);
}

#[test]
fn syncs_through_the_apps_adapter() {
    let folder = Folder::new("adapter");
    let (bridge, messages) = folder.bridge();
    let servers = json!([{"kind": "custom", "collections": null, "keepsRevisions": false}]);
    bridge.send(open(None, servers, true));
    bridge.send(insert(1, json!({"id": "a", "title": "mine"})));
    messages.reply(1);
    bridge.send(call(2, json!({"method": "start"})));

    let push = messages.ask("push");
    let event = &push["ask"]["events"][0];
    assert_eq!(event["type"], "create");
    assert_eq!(event["data"], json!({"id": "a", "title": "mine"}));
    let pull = messages.ask("pull");
    assert_eq!(pull["ask"]["collections"], json!(["todos", "items"]));
    assert_eq!(pull["ask"]["checkpoints"], json!({}));

    // A conflict with the write that is being pushed. The app reads while it decides.
    let deliver = |delivery: Value| {
        json!({"type": "deliver", "request": pull["request"], "delivery": delivery}).to_string()
    };
    bridge.send(deliver(
        json!({"kind": "count", "collection": "todos", "total": 2}),
    ));
    bridge.send(deliver(
        json!({"kind": "commit", "preview": false, "checkpoints": {"todos": "1"},
        "changes": [
            {"type": "update", "collection": "todos", "data": {"id": "a", "title": "theirs"}},
            {"type": "create", "collection": "todos", "data": {"id": "b"}},
            {"type": "delete", "collection": "items", "id": {"list": "l", "at": 1}},
        ]}),
    ));
    bridge.send(deliver(json!({"kind": "caughtUp", "collections": null})));
    let conflict = messages.ask("resolve");
    assert_eq!(conflict["ask"]["remote"]["data"]["title"], "theirs");
    assert_eq!(conflict["ask"]["local"]["title"], "mine");
    let merged = json!({"data": {"id": "a", "title": "both"}});
    bridge.send(
        json!({"type": "answer", "request": conflict["request"], "value": merged}).to_string(),
    );
    messages.event("remoteChanges");
    let progress = messages.take(|message| message["event"]["state"]["caughtUp"] == true);
    assert_eq!(progress["event"]["state"]["hasRemoteData"], true);
    bridge.send(call(3, all()));
    assert_eq!(
        messages.reply(3)["value"],
        json!([{"id": "a", "title": "both"}, {"id": "b"}])
    );

    // The server takes one write, and refuses the rest for good.
    let ids = json!([event["eventId"]]);
    bridge.send(
        json!({"type": "accept", "id": 4, "request": push["request"], "writes": ids}).to_string(),
    );
    assert_eq!(messages.reply(4).get("error"), None);
    bridge.send(json!({"type": "answer", "request": push["request"]}).to_string());
    bridge.send(
        json!({"type": "accept", "id": 5, "request": push["request"], "writes": ids}).to_string(),
    );
    assert!(messages.reply(5)["error"]
        .as_str()
        .unwrap()
        .contains("ended"));
    let push = messages.ask("push");
    let error = json!({"message": "never", "permanent": true});
    bridge.send(json!({"type": "answer", "request": push["request"], "error": error}).to_string());
    assert_eq!(messages.event("writeRejected")["event"]["reason"], "never");

    // Pausing cancels the pull, and starting goes on from its checkpoint.
    bridge.send(call(6, json!({"method": "pause"})));
    messages.take(|message| *message == json!({"type": "cancel", "request": pull["request"]}));
    bridge.send(call(7, json!({"method": "start"})));
    let pull = messages.ask("pull");
    assert_eq!(pull["ask"]["checkpoints"], json!({"todos": "1"}));

    // A change that cannot be read ends the pull, and it starts again.
    let bad = json!([{"type": "update", "collection": "todos", "data": 1}]);
    let commit = json!({"kind": "commit", "preview": false, "checkpoints": {}, "changes": bad});
    bridge.send(
        json!({"type": "deliver", "request": pull["request"], "delivery": commit}).to_string(),
    );
    messages.take(|message| {
        let reason = message["event"]["reason"].as_str();
        reason.is_some_and(|reason| reason.contains("must be an object"))
    });
    messages.ask("pull");
}

#[test]
fn asks_for_tokens_and_stops_waiting_when_closed() {
    let folder = Folder::new("tokens");
    let (bridge, messages) = folder.bridge();
    let servers = json!([
        {"kind": "custom", "collections": ["items"], "keepsRevisions": true},
        {"kind": "durableObject", "url": "http://127.0.0.1:9/sync"},
    ]);
    bridge.send(open(Some("app.db"), servers, false));
    bridge.send(call(1, json!({"method": "start"})));
    let token = messages.ask("token");
    assert_eq!(token["ask"]["server"], 1);
    let error = json!({"message": "signed out"});
    bridge.send(json!({"type": "answer", "request": token["request"], "error": error}).to_string());
    assert!(messages.event("failed")["event"]["reason"]
        .as_str()
        .unwrap()
        .contains("signed out"));
    let token = messages.ask("token");
    bridge.send(json!({"type": "answer", "request": token["request"], "value": 1}).to_string());
    messages.ask("token");

    bridge.shutdown();
    let (bridge, messages) = folder.bridge();
    bridge.send(open(Some("app.db"), json!([]), false));
    assert_eq!(messages.reply(0).get("error"), None);
}

fn todos_table() -> Value {
    json!({
        "type": "open", "id": 0, "client": "app", "database": null, "resolves": false,
        "servers": [],
        "collections": [{"name": "todos", "key": ["id"], "table": {"name": "todos", "booleans": ["done"], "json": ["tags"]}}],
    })
}

const TODOS: &str = "CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT, done INTEGER, tags TEXT)";

#[test]
fn queries_tables() {
    let folder = Folder::new("queries");
    let (bridge, messages) = folder.bridge();
    let mut open = todos_table();
    open["migrations"] = json!([TODOS]);
    bridge.send(open.to_string());
    bridge.send(insert(
        1,
        json!({"id": "a", "title": "one", "done": true, "tags": ["x"]}),
    ));
    bridge.send(insert(2, json!({"id": "b", "title": "two", "done": false})));
    let sql = "SELECT id, done, tags FROM todos WHERE done = ?";
    bridge.send(call(
        3,
        json!({"method": "query", "sql": sql, "arguments": [true]}),
    ));
    bridge.send(call(
        4,
        json!({"method": "queryRows", "sql": sql, "arguments": [false]}),
    ));
    bridge.send(call(
        5,
        json!({"method": "query", "sql": "DELETE FROM todos", "arguments": []}),
    ));
    assert_eq!(messages.reply(0).get("error"), None);
    assert_eq!(
        messages.reply(3)["value"],
        json!([{"id": "a", "done": 1, "tags": "[\"x\"]"}])
    );
    assert_eq!(messages.reply(4)["value"], json!([["b", 0, null]]));
    assert!(messages.reply(5)["error"].is_string());
    bridge.shutdown();
}

/// Runs the engine's transactions in a database of the app, until told to stop.
struct AppDatabase {
    bridge: Arc<Bridge>,
    messages: Arc<Messages>,
    database: rusqlite::Connection,
    last: u64,
}

impl AppDatabase {
    fn run(&self, step: &Value) -> rusqlite::Result<Vec<Vec<Value>>> {
        use rusqlite::types::{Value as Sql, ValueRef};
        let mut statement = self.database.prepare(step["sql"].as_str().unwrap())?;
        let arguments = step["arguments"].as_array().unwrap().iter();
        let arguments = arguments.map(|argument| match argument {
            Value::Null => Sql::Null,
            Value::String(text) => Sql::Text(text.clone()),
            number => number
                .as_i64()
                .map_or_else(|| Sql::Real(number.as_f64().unwrap()), Sql::Integer),
        });
        let columns = statement.column_count();
        let mut rows = statement.query(rusqlite::params_from_iter(arguments))?;
        let mut found = Vec::new();
        while let Some(row) = rows.next()? {
            let value = |at| match row.get_ref_unwrap(at) {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(value) => value.into(),
                ValueRef::Real(value) => value.into(),
                value => value.as_str().unwrap().into(),
            };
            found.push((0..columns).map(value).collect());
        }
        Ok(found)
    }

    /// One transaction. Returns why it was rolled back, if it was.
    fn transaction(&mut self) -> Option<String> {
        let request = self.messages.ask("transaction")["request"].clone();
        self.database.execute_batch("BEGIN IMMEDIATE").unwrap();
        let mut step = json!({"type": "step", "request": request});
        let failed = loop {
            self.last += 1;
            step["id"] = self.last.into();
            self.bridge.send(step.to_string());
            let reply = self.messages.reply(self.last);
            if let Some(error) = reply.get("error") {
                break Some(error.as_str().unwrap().to_owned());
            }
            if reply["value"].is_null() {
                break None;
            }
            step = match self.run(&reply["value"]) {
                Ok(rows) => json!({"type": "step", "request": request, "rows": rows}),
                Err(error) => {
                    json!({"type": "step", "request": request, "error": error.to_string()})
                }
            };
        };
        let mut answer = json!({"type": "answer", "request": request});
        if let Some(message) = &failed {
            self.database.execute_batch("ROLLBACK").unwrap();
            answer["error"] = json!({"message": message});
        } else {
            self.database.execute_batch("COMMIT").unwrap();
        }
        self.bridge.send(answer.to_string());
        failed
    }

    /// Runs transactions until the call is answered.
    fn until(&mut self, id: u64) -> Value {
        loop {
            let found = |message: &Value| {
                message["ask"]["kind"] == "transaction"
                    || (message["type"] == "reply" && message["id"] == id)
            };
            let message = self.messages.take(found);
            if message["type"] == "reply" {
                return message;
            }
            self.messages.0.lock().unwrap().insert(0, message);
            self.transaction();
        }
    }
}

#[test]
fn keeps_everything_in_the_apps_database() {
    let folder = Folder::new("adapter");
    let (bridge, messages) = folder.bridge();
    let database = rusqlite::Connection::open_in_memory().unwrap();
    database.execute_batch(TODOS).unwrap();
    let mut app = AppDatabase {
        bridge: bridge.clone(),
        messages: messages.clone(),
        database,
        last: 1000,
    };
    let mut open = todos_table();
    open["appDatabase"] = true.into();
    bridge.send(open.to_string());
    // Waits until the client is open, which takes messages of the app.
    bridge.send(insert(
        1,
        json!({"id": "a", "title": "one", "done": true, "tags": ["x"]}),
    ));
    assert_eq!(app.until(0).get("error"), None);
    assert_eq!(app.until(1).get("error"), None);
    let sql = json!({"sql": "SELECT title, done, tags FROM todos", "arguments": []});
    let rows = app.run(&sql).unwrap();
    assert_eq!(rows, [[json!("one"), json!(1), json!("[\"x\"]")]]);
    bridge.send(call(2, all()));
    assert_eq!(app.until(2)["value"][0]["tags"], json!(["x"]));

    // A statement that fails rolls everything back.
    bridge.send(insert(3, json!({"id": "a", "title": "again"})));
    app.database.execute_batch("DROP TABLE todos").unwrap();
    assert!(app.until(3)["error"].is_string());

    // Values that SQLite does not have.
    app.database.execute_batch(TODOS).unwrap();
    bridge.send(call(4, all()));
    let request = messages.ask("transaction")["request"].clone();
    let step = |id: u64, rows: Value| {
        bridge
            .send(json!({"type": "step", "id": id, "request": request, "rows": rows}).to_string());
        messages.reply(id)
    };
    assert!(step(5, Value::Null)["value"]["sql"].is_string());
    assert!(step(6, json!([[{"a": 1}]]))["error"].is_string());
    bridge.send(
        json!({"type": "answer", "request": request, "error": {"message": "rolled back"}})
            .to_string(),
    );
    let error = messages.reply(4)["error"].as_str().unwrap().to_owned();
    assert!(error.contains("rows as arrays"), "{error}");
    let late = step(7, json!([]));
    assert_eq!(late["error"], "ez_sync: the transaction has ended");
    bridge.shutdown();
}
