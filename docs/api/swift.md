---
title: Swift
description: Everything that the EzSync package for iOS exports.
---

```swift
let client = try await SyncClient.open(.file("app.db"), collections: [Todo.self], server: server)
client.start()
```

Guide: [iOS](../guides/ios.md).

## `SyncRecord`

A protocol for the type of a collection's rows. It adds to `Codable` and `Sendable`:

| Property         | Type       | Meaning                                                            |
| ---------------- | ---------- | ------------------------------------------------------------------ |
| `collectionName` | `String`   | The collection's name on the server. Required.                     |
| `primaryKey`     | `[String]` | The key's fields, several for a composite key. Default: `["id"]`   |

A property that is `nil` is saved as `null`.

## `SyncClient.open`

| Argument      | Type                                        | Meaning                                                                    |
| ------------- | ------------------------------------------- | -------------------------------------------------------------------------- |
| first         | `Storage`                                   | `.file(name)` in Application Support, `.url(fileURL)` or `.memory`. Required. |
| `collections` | `[any SyncRecord.Type]`                     | The types to sync. Required.                                               |
| `server`      | `DurableObject?`                            | Where to sync. Default: `nil`, only on the device                          |
| `resolver`    | `(Conflict) throws -> Resolution`           | Decides conflicts. Default: local writes win                               |

`DurableObject(url:token:)` takes the URL of your sync route (`https://` or `wss://`) and an async closure that returns a token.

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
| `insert(_:)`, `update(_:)`, `delete(_:)`     | Write one row.                                                           |
| `update(_:fields:)`                          | Writes some fields. They must include the key.                           |
| `delete(_:key:)`                             | Deletes by key.                                                          |
| `write(_:)`                                  | Saves several writes together, or none.                                  |

For a composite key, `key` is an `Encodable` value with the key's fields.

## Writes that wait

| Member              | What it does                                                                          |
| ------------------- | ------------------------------------------------------------------------------------- |
| `pendingWrites`     | How many writes the server does not have, now and after each change.                  |
| `rejectedWrites()`  | The ids of the writes that the server refused since the client was opened.            |
| `retryRejected()`   | Sends the refused writes again.                                                       |
| `discard(_:)`       | Drops a refused write. The row on the device keeps its value.                         |

## `SyncEvent`

| Case                                         | When                                                                          |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| `.localChanges([Change])`                    | This app's writes were saved.                                                 |
| `.remoteChanges([Change])`                   | Changes from the server were saved.                                           |
| `.synced`                                    | The server took writes, or sent changes.                                      |
| `.failed(reason:)`                           | Syncing failed. The client tries again by itself.                             |
| `.writeRejected(writeID:collection:reason:)` | The server refused a write for good.                                          |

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
