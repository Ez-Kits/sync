Local-first sync for native Rust apps, on the same engine as EzSync's browser client.

A `Client` keeps the app's synced rows and the outbox of local writes in one SQLite database. Writes commit locally at once and are pushed in order; refused writes are parked; pulled batches commit with their checkpoint; and conflicts go through your resolver. Pause the client when the app goes to the background and resume it when it comes back: nothing is lost in between.

```rust
use ezsync::{Client, Collection, SyncEvent};
use serde::{Deserialize, Serialize};

#[derive(Collection, Serialize, Deserialize)]
#[ezsync(name = "todos")] // key defaults to `id`; `#[ezsync(key("a", "b"))]` for a composite key
struct Todo {
    id: String,
    title: String,
}

let client = Client::builder()
    .path("app.db")
    .collection::<Todo>()
    .transport(transport)
    .build()
    .await?;
let mut events = client.subscribe();
client.start();
client.insert(&Todo { id: "1".into(), title: "Write docs".into() }).await?;
let todos: Vec<Todo> = client.all()?;
while let Ok(event) = events.recv().await {
    if let SyncEvent::RemoteChanges(changes) = event { /* refresh the UI */ }
}
```

## Durable Object

With the default `durable-object` feature, a client syncs with an EzSync Durable Object (`@ez-kits/sync-durable-object/server`) over a WebSocket, as the browser client does:

```rust
let client = Client::builder()
    .path("app.db")
    .collection::<Todo>()
    .durable_object(DurableObject::new("wss://app.example.com/sync", || current_token()))
    .build()
    .await?;
```

To sync some collections elsewhere, give them a transport of their own with `transport_for` or `durable_object_for`. Your own transport implements `ezsync::core::engine::Transport`. When some collections have a transport, the others stay on the device.

Enable the `tls` feature for `wss://` URLs. If your auth SDK gets tokens over the network, use `DurableObject::with_async_token`. Pushes go over the open socket only; while it is closed they wait and are retried.

The client is single-threaded: create and use it inside a `tokio::task::LocalSet`.

## Tables and queries

Rows are stored as JSON documents in `ez_sync_rows`, next to the engine's `ez_sync_*` tables. To query them, give a collection a table of yours:

```rust
let client = Client::builder()
    .path("app.db")
    .migrations(["CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL)"])
    .collection::<Todo>()
    .table("todos", "todos")
    .build()
    .await?;
let found: Vec<Todo> = client.query("SELECT * FROM todos WHERE title LIKE ?", &[json!("%docs%")])?;
```

Each migration runs once per database. Fields without a column are left out, and columns declared as `BOOLEAN` or `JSON` hold booleans, lists and objects. Rows a collection had before are moved to its table.

To keep everything in a database that another library opened, implement `DatabaseAdapter` and pass it to `ClientBuilder::database`. Read it with that library, or with `Client::fetch_row` and `Client::fetch_rows`.
