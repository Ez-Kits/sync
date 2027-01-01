---
title: How it works
description: The layers, the outbox, many tabs, and what is guaranteed.
---

This page gives you the mental model of the web client, which Electron and Tauri apps use too. You do not need it to get started, but it explains almost every "why does it do that?" question.

On iOS, Android and React Native, the outbox, the pull and the guarantees are the same. There are no tabs, and the engine opens the database itself.

## The layers

```text
application
   │  client.collections.*, liveQuery, startSync / stopSync
   ▼
sync client           (@ez-kits/sync-client-core, on the Rust sync core in WebAssembly)
   │  change bus · pull and push · tab channel · the outbox, checkpoints, ...
   ├──────────────►  sync adapter (Firestore, Realtime Database, Durable Objects, your own)
   ▼
DB adapter            (Drizzle, TypeORM)
   │  CRUD for collections · transactions
   ▼
DB storage            (exec, transaction, dialect, role)
   │  leader election and forwarding across tabs
   ▼
DB engine             (sql.js, SQLite WASM, PGlite), opened only by the leader
```

Each layer only knows the contract of the layer below it. That is why you can mix and match: any DB adapter runs on any DB storage of the same dialect, and the sync adapter never touches the database.

## What happens when you write

When you call `client.collections.todos.insert(todo)`:

1. Ez Sync gives the write an **event id** and opens **one database transaction**.
2. In that transaction it writes the row, and appends an **outbox event** ("create todo X"). A record with outbox events has unpushed changes.
3. The transaction commits. Both are saved together, or neither is.
4. Live queries in **every tab** re-run.
5. If sync is running, the outbox is **pushed** to the backend. Only after the backend confirms is the event removed from the outbox. On a collection with [revisions](../guides/revisions.md), each pushed write carries the record's next `rev`, and the confirmation stores it.

Because the outbox is in the same database and the same transaction as the row, a crash or a closed tab never loses a write, and never pushes a write that was not saved locally.

## What happens when remote data arrives

The sync adapter **pulls** changes in batches. For each batch Ez Sync:

1. opens one transaction,
2. applies each change (insert or update by primary key, or delete),
3. saves the batch's **checkpoint** (a bookmark of how far the pull got) in the same transaction,
4. commits, then refreshes live queries in every tab.

If anything fails, nothing of the batch is kept, and the pull restarts from the last saved checkpoint. No change is skipped.

If a pulled change hits a record that still has outbox events (local writes not pushed yet), that is a **conflict**. By default the local writes win. You can change this with a [conflict resolver](../guides/conflict-resolution.md).

On a collection with [revisions](../guides/revisions.md), the change's `rev` decides first: a stale echo is dropped, and only a write from another device counts as a conflict.

## Many tabs, one database

Most browser databases allow only one holder at a time. Ez Sync handles this with a **leader**:

- Each tab starts its own storage worker.
- The workers use a Web Lock to elect one **leader**. Only the leader opens the database engine.
- The other tabs are **followers**. Their queries and transactions are forwarded to the leader.
- **Only the leader syncs.** Calling `startSync()` in a follower asks the leader to sync.
- When the leader tab closes, another tab takes over, reopens the saved database and continues.

This is invisible to your code: every tab can read, write and run live queries. You can see which role a tab has with `client.role` and `client.subscribeRole()`.

## Where state lives

Everything that matters is stored in the local database next to your rows, in tables Ez Sync creates and upgrades itself:

| Table                           | What it holds                                                        |
| ------------------------------- | -------------------------------------------------------------------- |
| `ez_sync_events`                | The **outbox**: local writes not yet confirmed by the backend        |
| `ez_sync_applied_events`        | Event ids already applied, so a retried write is not applied twice   |
| `ez_sync_checkpoints`           | The pull checkpoint of each collection                               |
| `ez_sync_skipped_remote_events` | Remote changes held back because of a conflict                       |
| `ez_sync_revisions`             | The last revision seen of each record, on collections with revisions |
| `ez_sync_meta`                  | The schema version of these tables                                   |

Do not write to these tables. Deleting the whole database (for example on sign-out) is safe: the next pull simply starts from scratch.

## The guarantees

- **No lost writes.** A write leaves the outbox only when the backend accepted it, or when your app discards it on purpose.
- **Order is kept.** Writes are pushed in the order they were committed, across all tabs.
- **No skipped pulls.** A pulled batch and its checkpoint are saved together.
- **Rejected writes do not block sync.** A write the backend rejects is set aside and retried later; everything else keeps syncing. See [Handle rejected writes](../guides/rejected-writes.md).
- **Your choice on conflicts.** A conflict is decided by your resolver, and the outbox is updated to match the decision.

## The trade-offs

- Pushes run **one at a time**, so the order is kept.
- A slow transaction blocks the database for **every tab** until it ends (it is rolled back after 10 seconds of inactivity by default).
- A push can be **sent twice** (for example after a network error once the server already saved it). Backends must accept the same write twice. The Firebase adapters and the Durable Object server do.

For the full reasoning behind each decision, see the [architecture decisions](https://github.com/Ez-Kits/sync/blob/main/architecture.md).
