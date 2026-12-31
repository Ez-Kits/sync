---
title: Conflicts and rejected writes on iOS
sidebarTitle: Conflicts and rejected writes
description: Decide which change wins, and handle writes that the server will not take.
---

## Show what is waiting

`pendingWrites` counts the writes that the server does not have yet, rejected ones included:

```swift
for try await count in client.pendingWrites {
    status = count == 0 ? "Everything is synced" : "\(count) waiting to sync"
}
```

## Decide conflicts

A conflict is a record that changed on the server while this device had its own unsent change. The local change wins, unless you pass a `resolver`. This one keeps the newer change:

```swift {5-11}
let client = try await SyncClient.open(
    .file("todos.db"),
    collections: [Todo.self],
    servers: [server],
    resolver: { conflict in
        guard let mine = try conflict.localRow(Todo.self),
            let theirs = try conflict.remoteRow(Todo.self)
        else { return .remote }
        return mine.updatedAt >= theirs.updatedAt ? .local : .remote
    }
)
```

Return `.local`, `.remote`, or `.merge(row)` with a row to save and send:

```swift
var merged = theirs
merged.completed = mine.completed || theirs.completed
return .merge(merged)
```

The resolver runs while the database is locked, so do not use the client in it. With several collections, check `conflict.collection` first.

## Handle rejected writes

A write that the server rejects for good is set aside, so that other records keep syncing:

```swift
for await event in client.events {
    if case .writeRejected(let writeID, let collection, let reason) = event {
        problem = "The server rejected a change to \(collection): \(reason)"
        try await client.discard(writeID)
    }
}
```

`discard` stops sending it. The row on the device keeps its value until you change it.

To send rejected writes again, such as after the user signed in, call `client.retryRejected()`.
