---
title: Kotlin
description: Everything that the ezsync-android library exports.
---

```kotlin
val client = SyncClient.open(context, "app.db", listOf(todos), server)
client.start()
```

Guide: [Android](../guides/android.md).

## `syncCollection`

`syncCollection<Todo>("todos")` describes a collection of a `@Serializable` type. The first argument is its name on the server. Add the key's fields if the key is not `id`, several for a composite key: `syncCollection<Member>("members", "groupId", "userId")`.

## `SyncClient.open`

| Argument      | Type                      | Meaning                                                         |
| ------------- | ------------------------- | --------------------------------------------------------------- |
| `context`     | `Context`                 | Any context of the app. Required.                               |
| `name`        | `String`                  | The file's name among the app's databases. Required.            |
| `collections` | `List<SyncCollection<*>>` | The collections to sync. Required.                              |
| `server`      | `DurableObject?`          | Where to sync. Default: `null`, only on the device              |
| `resolver`    | `ConflictResolver?`       | Decides conflicts. Default: `null`, local writes win            |

A second `open` takes a `path` instead of `context` and `name`. A `null` path keeps the data in memory.

`DurableObject(url) { token }` takes the URL of your sync route (`https://` or `wss://`) and a suspending function that returns a token.

## Sync

| Member               | What it does                                                                     |
| -------------------- | -------------------------------------------------------------------------------- |
| `syncWhileVisible()` | Syncs while the app is on screen, until its coroutine is cancelled.              |
| `start()`, `pause()` | Start and stop syncing yourself. Reads and writes keep working while paused.     |
| `pushNow()`          | Tries to send waiting writes now.                                                |
| `events`             | A `SharedFlow<SyncEvent>` of what happens from now on.                           |
| `write { }`          | Saves several writes together, or none, with `insert`, `update` and `delete`.    |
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
| `rejectedWrites()` | The ids of the writes that the server refused since the client was opened. |
| `retryRejected()`  | Sends the refused writes again.                                            |
| `discard(writeId)` | Drops a refused write. The row on the device keeps its value.              |

## `SyncEvent`

| Type                                         | When                                              |
| -------------------------------------------- | ------------------------------------------------- |
| `LocalChanges(changes)`                      | This app's writes were saved.                     |
| `RemoteChanges(changes)`                     | Changes from the server were saved.               |
| `Synced`                                     | The server took writes, or sent changes.          |
| `Failed(reason)`                             | Syncing failed. The client tries again by itself. |
| `WriteRejected(writeId, collection, reason)` | The server refused a write for good.              |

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
