---
title: Kotlin
sidebarTitle: Sync client
description: Everything that the ezsync-android library exports.
---

```kotlin
val client = SyncClient.open(context, "app.db", listOf(todos), listOf(server))
client.start()
```

New here? Start with the [Android quick start](../android/quick-start.md).

## `syncCollection`

`syncCollection<Todo>("todos")` describes a collection of a `@Serializable` type. The first argument is its name on the server. Add the key's fields if the key is not `id`, several for a composite key: `syncCollection<Member>("members", "groupId", "userId")`. `table = "todos"` keeps the rows in that table, with a column for each property. Without it, they are kept as JSON.

## `SyncClient.open`

| Argument      | Type                      | Meaning                                                         |
| ------------- | ------------------------- | --------------------------------------------------------------- |
| `context`     | `Context`                 | Any context of the app. Required.                               |
| `name`        | `String`                  | The file's name among the app's databases. Required.            |
| `collections` | `List<SyncCollection<*>>` | The client's collections. Required.                             |
| `servers`     | `List<SyncServer>`        | Where to sync. Default: none, only on the device                |
| `migrations`  | `List<String>`            | SQL that creates and changes your tables. Each runs once per database. Default: none |
| `resolver`    | `ConflictResolver?`       | Decides conflicts. Default: `null`, local writes win            |

A second `open` takes a `path` instead of `context` and `name`. A `null` path keeps the data in memory. A third takes a [`DatabaseAdapter`](#databaseadapter), to keep the data in your own database, and no `migrations`.

A `SyncServer` is a `DurableObject` or a [`SyncAdapter`](#syncadapter). One server at most can go without `collections`: it syncs those that no other server lists.

`DurableObject(url, collections = null) { token }` takes the URL of your sync route (`https://` or `wss://`), a list of collections or `null`, and a suspending function that returns a token.

## `SyncAdapter`

An interface for a server of your own. See [Sync with your own server](../android/own-server.md).

| Member           | Meaning                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `pull(stream)`   | Brings the server's changes, until it is cancelled. Returning means that nothing is left.     |
| `push(batch)`    | Sends writes. Returning means that the server saved all of them.                              |
| `collections`    | The `SyncCollection`s it syncs. Default: `null`, every one that no other server lists         |
| `keepsRevisions` | Whether the server keeps and checks a revision of each record. Default: `false`               |

`push` can throw `PushRejectedException(message)` for writes that the server will never take, and `PushConflictException(records)` with what the server has when another device was first. After any other exception, the writes are sent again.

| `PullStream`                         | What it does                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `collections`, `checkpoints`         | What to pull, and where the last pull stopped, by collection name.                      |
| `commit(changes, checkpoints)`       | Saves changes and checkpoints together.                                                 |
| `preview(collection, changes)`       | Saves a few first rows, which the pull brings again.                                    |
| `count(collection, total)`           | Says how many changes come, for a progress bar.                                         |
| `caughtUp()`                         | Everything the server has now was delivered.                                            |
| `fail(error)`                        | Ends the pull. It starts again later.                                                   |

Make changes with `RemoteChange.save(todos, row, rev)`, `RemoteChange.save("todos", fields, rev)` and `RemoteChange.delete("todos", key, rev)`. `rev` is only for servers with revisions.

A `PushBatch` has the `writes`, the `clientId` of this device's database, and `accept(writes)` for a batch that you send in parts. A `PendingWrite` has an `id`, `collection`, `kind`, `recordId`, `key`, `data` and `rev`.

## `DatabaseAdapter`

An interface for your own SQLite database, version 3.24 or newer. See [Keep the data in your own database](../android/own-database.md).

`transaction(work)` runs `work` in one transaction that can write, commits when it returns, and rolls back when it throws. `work` takes a `DatabaseTransaction` of yours:

| Member                    | Meaning                                                               |
| ------------------------- | --------------------------------------------------------------------- |
| `execute(sql, arguments)` | Runs a statement that returns no rows.                                |
| `query(sql, arguments)`   | Runs a query, and returns rows of values in the order of its columns. |

A value is `null`, a `Long`, a `Double` or a `String`. Placeholders are `?1`, `?2` and so on.

## Sync

| Member               | What it does                                                                     |
| -------------------- | -------------------------------------------------------------------------------- |
| `syncWhileVisible()` | Syncs while the app is on screen, until its coroutine is cancelled.              |
| `start()`, `pause()` | Start and stop syncing yourself. Reads and writes keep working while paused.     |
| `pushNow()`          | Tries to send waiting writes now.                                                |
| `events`             | A `SharedFlow<SyncEvent>` of what happens from now on.                           |
| `write { }`          | Saves several writes together, or none, with `insert`, `update` and `delete`.    |
| `query<Todo>(sql, ...)` | Runs a `SELECT` on your tables, with the values of its placeholders.          |
| `liveQuery(todos) { }` | A `Flow` of the block's result, again after each change to the listed collections. None means all. |
| `collection(todos)`  | A `CollectionClient`, which reads and writes one collection.                     |
| `close()`            | Stops syncing and closes the file.                                               |

## `CollectionClient`

| Member                                  | What it does                                                    |
| --------------------------------------- | --------------------------------------------------------------- |
| `all()`, `get(key)`                     | Read every row, or one.                                         |
| `observe()`, `observe(key)`             | The same, again after each change, as a `Flow`.                 |
| `insert(row)`, `update(row)`, `delete(row)` | Write one row.                                              |
| `updateFields(fields)`                  | Writes some fields. They must include the key.                  |
| `deleteByKey(key)`                      | Deletes by key.                                                 |
| `pullState`                             | A `StateFlow<PullState>` with how far the download is.          |

A key is a `String` or a `Long`. For a composite key, `get` and `deleteByKey` take a `JsonObject` with its fields.

## Writes that wait

| Member             | What it does                                                               |
| ------------------ | -------------------------------------------------------------------------- |
| `pendingWrites`    | How many writes the server does not have, now and after each change.       |
| `rejectedWrites()` | The ids of the writes that the server rejected since the client was opened. |
| `retryRejected()`  | Sends the rejected writes again.                                            |
| `discard(writeId)` | Drops a rejected write. The row on the device keeps its value.              |

## `SyncEvent`

| Type                                         | When                                              |
| -------------------------------------------- | ------------------------------------------------- |
| `LocalChanges(changes)`                      | This app's writes were saved.                     |
| `RemoteChanges(changes)`                     | Changes from the server were saved.               |
| `Synced`                                     | The server took writes, or sent changes.          |
| `Failed(reason)`                             | Syncing failed. The client tries again by itself. |
| `WriteRejected(writeId, collection, reason)` | The server rejected a write for good.              |

A `Change` has the `collection`, `recordId`, `kind` (`CREATE`, `UPDATE` or `DELETE`) and `data`. `change.row(todos)` gives you the row, or `null` for a deleted one.

## `PullState`

| Property        | Type       | Meaning                                                              |
| --------------- | ---------- | -------------------------------------------------------------------- |
| `available`     | `Boolean`  | The data was downloaded before, or just now, so there is something to show. |
| `hasRemoteData` | `Boolean?` | Whether the server has data for the collection. `null` until known.  |
| `caughtUp`      | `Boolean`  | The server's current data is here.                                   |
| `pulled`        | `Long`     | How many changes this download brought.                              |
| `total`         | `Long?`    | How many it will bring, when the server counted them.                |
| `lastPulledAt`  | `Long?`    | When a download last brought something, in milliseconds since 1970.  |

## `SyncException`

What every call of the client throws when the database or a write fails. `message` says why.
