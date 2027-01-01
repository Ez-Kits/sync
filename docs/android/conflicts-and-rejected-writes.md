---
title: Conflicts and rejected writes on Android
sidebarTitle: Conflicts and rejected writes
description: Decide which change wins, and handle writes that the server will not take.
---

## Show what is waiting

`pendingWrites` counts the writes that the server does not have yet, rejected ones included:

```kotlin
client.pendingWrites.collect { count ->
    status = if (count == 0L) "Everything is synced" else "$count waiting to sync"
}
```

## Decide conflicts

A conflict is a record that changed on the server while this device had its own unsent change. The local change wins, unless you pass a `resolver`. This one keeps the newer change:

```kotlin
val client = SyncClient.open(context, "todos.db", listOf(todos), listOf(server)) { conflict ->
    val mine = conflict.local(todos)
    val theirs = conflict.remote(todos)
    if (mine != null && theirs != null && mine.updatedAt >= theirs.updatedAt) {
        Resolution.Local
    } else {
        Resolution.Remote
    }
}
```

Return `Resolution.Local`, `Resolution.Remote`, or a merged row to save and send:

```kotlin
Resolution.merge(todos, theirs.copy(completed = mine.completed || theirs.completed))
```

The resolver runs while the database is locked, so do not use the client in it. With several collections, check `conflict.collection` first.

## Handle rejected writes

A write that the server rejects for good is set aside, so that other records keep syncing:

```kotlin
client.events.collect { event ->
    if (event is SyncEvent.WriteRejected) {
        problem = "The server rejected a change to ${event.collection}: ${event.reason}"
        client.discard(event.writeId)
    }
}
```

`discard` stops sending it. The row on the device keeps its value until you change it.

To send rejected writes again, such as after the user signed in, call `client.retryRejected()`.
