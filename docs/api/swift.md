---
title: Swift
sidebarTitle: Sync client
description: Everything that the EzSync package for iOS exports.
---

```swift
let client = try await SyncClient.open(.file("app.db"), collections: [Todo.self], servers: [server])
client.start()
```

New here? Start with the [iOS quick start](../ios/quick-start.md).

## `SyncRecord`

A protocol for the type of a collection's rows. It adds to `Codable` and `Sendable`:

| Property         | Type       | Meaning                                                            |
| ---------------- | ---------- | ------------------------------------------------------------------ |
| `collectionName` | `String`   | The collection's name on the server. Required.                     |
| `primaryKey`     | `[String]` | The key's fields, several for a composite key. Default: `["id"]`   |
| `table`          | `SyncTable?` | The table that holds the rows. Default: `nil`, rows are kept as JSON |

A property that is `nil` is saved as `null`.

A `SyncTable` is a table's name, such as `"todos"`. `SyncTable("todos", booleans: ["completed"], json: ["tags"])` also names the columns that hold a `Bool` as `0` or `1`, and arrays or nested values as JSON. Columns declared as `BOOLEAN` or `JSON` need no mention.

## `SyncClient.open`

| Argument      | Type                                        | Meaning                                                                    |
| ------------- | ------------------------------------------- | -------------------------------------------------------------------------- |
| first         | `Storage`                                   | `.file(name)` in Application Support, `.url(fileURL)` or `.memory`. Required. |
| `collections` | `[any SyncRecord.Type]`                     | The types of the client's collections. Required.                           |
| `migrations`  | `[String]`                                  | SQL that creates and changes your tables. Each runs once per database. Default: none |
| `servers`     | `[any SyncServer]`                          | Where to sync. Default: none, only on the device                           |
| `resolver`    | `(Conflict) throws -> Resolution`           | Decides conflicts. Default: local writes win                               |

The first argument can also be a [`DatabaseAdapter`](#databaseadapter), to keep the data in your own database. There are no `migrations` then.

A `SyncServer` is a `DurableObject` or a [`SyncAdapter`](#syncadapter). One server at most can go without `collections`: it syncs those that no other server lists.

`DurableObject(url:collections:token:)` takes the URL of your sync route (`https://` or `wss://`), a list of types or `nil`, and an async closure that returns a token.

## `SyncAdapter`

A protocol for a server of your own. See [Sync with your own server](../ios/own-server.md).

| Member           | Meaning                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `pull(_:)`       | Brings the server's changes, until its task is cancelled. Returning means that nothing is left. |
| `push(_:)`       | Sends writes. Returning means that the server saved all of them.                              |
| `collections`    | The types it syncs. Default: `nil`, every one that no other server lists                      |
| `keepsRevisions` | Whether the server keeps and checks a revision of each record. Default: `false`               |

`push` can throw `PushError.rejected(reason:)` for writes that the server will never take, and `PushError.conflict(_:)` with what the server has when another device was first. After any other error, the writes are sent again.

| `PullStream`                   | What it does                                                             |
| ------------------------------ | ------------------------------------------------------------------------ |
| `collections`, `checkpoints`   | What to pull, and where the last pull stopped, by collection name.       |
| `commit(_:checkpoints:)`       | Saves changes and checkpoints together.                                  |
| `preview(_:_:)`                | Saves a few first rows of a collection, which the pull brings again.     |
| `count(_:total:)`              | Says how many changes come, for a progress bar.                          |
| `caughtUp()`                   | Everything the server has now was delivered.                             |
| `fail(_:)`                     | Ends the pull. It starts again later.                                    |

Make changes with `RemoteChange.save(row, rev:)`, `RemoteChange.save(in:json:rev:)`, `RemoteChange.delete(Todo.self, key:, rev:)` and `RemoteChange.delete(in:key:rev:)`. `rev` is only for servers with revisions.

A `PushBatch` has the `writes`, the `clientID` of this device's database, and `accept(_:)` for a batch that you send in parts. A `PendingWrite` has an `id`, `collection`, `kind`, `recordID`, `keyJSON`, `json` and `rev`.

## `DatabaseAdapter`

A protocol for your own SQLite database, version 3.24 or newer. See [Keep the data in your own database](../ios/own-database.md).

`transaction(_ work:)` runs `work` in one transaction that can write, commits when it returns, and rolls back when it throws. `work` blocks its thread, so run it on your library's queue. It takes a `DatabaseTransaction` of yours:

| Member                | Meaning                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| `execute(_:_:)`       | Runs a statement that returns no rows.                                     |
| `query(_:_:)`         | Runs a query, and returns rows of values in the order of its columns.      |

A value is a `SQLValue`: `.null`, `.integer`, `.real` or `.text`. Placeholders are `?1`, `?2` and so on.

## Sync

| Member                | What it does                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `syncWhileVisible()`  | Syncs while the app is on screen, until its task is cancelled. iOS only, not in extensions. |
| `start()`, `pause()`  | Start and stop syncing yourself. Reads and writes keep working while paused.               |
| `pushNow()`           | Tries to send waiting writes now.                                                          |
| `pullState(of:)`      | An `AsyncStream<PullState>` with how far a collection's download is.                       |
| `events`              | An `AsyncStream<SyncEvent>` of what happens from now on.                                   |
| `close()`             | Stops syncing and closes the file. The streams end.                                        |

## Read and write

| Member                                       | What it does                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| `all(_:)`, `get(_:key:)`                     | Read every row, or one.                                                  |
| `observe(_:)`, `observe(_:key:)`             | The same, again after each change, as an `AsyncThrowingStream`.          |
| `query(_:_:_:)`                              | Runs a `SELECT` on your tables: a row type, the SQL and its arguments.   |
| `liveQuery(_:query:)`                        | The result of a closure, again after each change to the listed collections. None means all. |
| `insert(_:)`, `update(_:)`, `delete(_:)`     | Write one row.                                                           |
| `update(_:fields:)`                          | Writes some fields. They must include the key.                           |
| `delete(_:key:)`                             | Deletes by key.                                                          |
| `write(_:)`                                  | Saves several writes together, or none.                                  |

For a composite key, `key` is an `Encodable` value with the key's fields.

## Writes that wait

| Member              | What it does                                                                          |
| ------------------- | ------------------------------------------------------------------------------------- |
| `pendingWrites`     | How many writes the server does not have, now and after each change.                  |
| `rejectedWrites()`  | The ids of the writes that the server rejected since the client was opened.            |
| `retryRejected()`   | Sends the rejected writes again.                                                       |
| `discard(_:)`       | Drops a rejected write. The row on the device keeps its value.                         |

## `SyncEvent`

| Case                                         | When                                                                          |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| `.localChanges([Change])`                    | This app's writes were saved.                                                 |
| `.remoteChanges([Change])`                   | Changes from the server were saved.                                           |
| `.synced`                                    | The server took writes, or sent changes.                                      |
| `.failed(reason:)`                           | Syncing failed. The client tries again by itself.                             |
| `.writeRejected(writeID:collection:reason:)` | The server rejected a write for good.                                          |

A `Change` has the `collection`, `recordID`, `kind` (`.create`, `.update` or `.delete`) and `json`. `change.row(Todo.self)` gives you the row, or `nil` for a deleted one.

## `PullState`

| Property        | Type    | Meaning                                                               |
| --------------- | ------- | --------------------------------------------------------------------- |
| `isAvailable`   | `Bool`  | The data was downloaded before, or just now, so there is something to show. |
| `hasRemoteData` | `Bool?` | Whether the server has data for the collection. `nil` until known.    |
| `isCaughtUp`    | `Bool`  | The server's current data is here.                                    |
| `pulled`        | `Int`   | How many changes this download brought.                               |
| `total`         | `Int?`  | How many it will bring, when the server counted them.                 |
| `lastPulledAt`  | `Date?` | When a download last brought something.                               |

## `SyncError`

What every call of the client throws when the database or a write fails. `message` says why.
