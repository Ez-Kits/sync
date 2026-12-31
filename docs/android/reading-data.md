---
title: Show data on Android
sidebarTitle: Show data
description: Read rows once or live, and show the first download.
---

## Read every row, live

`observe()` is a `Flow` of every row: now, and again after each change, from this device or another one. In Jetpack Compose:

```kotlin file=TodoList.kt
@Composable
fun TodoList(client: SyncClient) {
    val rows = remember(client) { client.collection(todos) }
    val list by remember(rows) { rows.observe() }.collectAsStateWithLifecycle(emptyList())

    LazyColumn {
        items(list, key = { it.id }) { todo -> Text(todo.title) }
    }
}
```

Rows come in the order of their keys. Sort and filter them in Kotlin, or [with SQL](tables-and-sql.md).

## Read one row, live

With a key, you follow one row. It is `null` while there is none:

```kotlin
client.collection(todos).observe("todo-1").collect { todo ->
    title = todo?.title ?: "Deleted"
}
```

## Read once

```kotlin
val list = client.collection(todos).all()
val todo = client.collection(todos).get("todo-1")
```

## Show the first download

On a new device, the list is empty until the first rows arrive. `pullState` tells an empty list from one that is still loading:

```kotlin
client.collection(todos).pullState.collect { state ->
    val total = state.total
    status = when {
        !state.available -> "Loading"
        total != null && !state.caughtUp -> "Downloaded ${state.pulled} of $total"
        else -> ""
    }
}
```

`available` stays `true` on later starts, also offline, because the data is on the device. Do not wait for `caughtUp` before you show the rows: it needs a connection.
