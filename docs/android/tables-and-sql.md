---
title: Query with SQL on Android
sidebarTitle: Query with SQL
description: Keep a collection in a table, and sort, filter and join it with SQL.
---

Without a table, Ez Sync keeps rows as JSON, and you sort and filter them in Kotlin. That reads every row each time. For more than a few thousand rows, or to join collections, give the collection a table.

## Give the collection a table

Name the table in `table`:

```kotlin file=Todo.kt
val todos = syncCollection<Todo>("todos", table = "todos")
```

Create it with a migration when you open the client, with a column for each property:

```kotlin {6-15}
val client = SyncClient.open(
    context,
    "todos.db",
    listOf(todos),
    listOf(server),
    migrations = listOf(
        """
        CREATE TABLE todos (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            completed INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL
        )
        """,
    ),
)
```

Booleans are stored as `0` and `1`, and lists and nested classes as JSON text. They come back as the types of your class. A property such as `val tags: List<String>` needs a column `tags TEXT NOT NULL`.

A collection that had no table before moves its rows there by itself.

## Run a query

`query` runs a `SELECT`. `liveQuery` runs it again after each change to the collections you list, from this device or another one:

```kotlin
val open = client.query<Todo>("SELECT * FROM todos WHERE completed = ?", false)

val live = client.liveQuery(todos) {
    query<Todo>("SELECT * FROM todos WHERE NOT completed ORDER BY updatedAt DESC")
}
live.collect { list -> show(list) }
```

List every collection that the query reads. The `Flow` leaves out a result that equals the one before.

A row can be any `@Serializable` class with properties named like the columns, such as one for a count or a join:

```kotlin
@Serializable
data class Count(val total: Long)

val counts = client.query<Count>("SELECT COUNT(*) AS total FROM todos")
```

## Change a table later

Each migration runs once per database, in order. Add a new one at the end, and never edit or remove one that users already ran:

```kotlin
migrations = listOf(
    createTodos,
    "ALTER TABLE todos ADD COLUMN note TEXT",
)
```

## Rules for tables

- **Queries only read.** Save changes [through the client](saving-data.md), so that they sync.
- **No foreign keys between synced tables.** Their rows can arrive in any order, and SQLite would refuse a todo that comes before its list. Join on the id instead.
- **No binary columns.** Rows sync as JSON, so a query that returns a `BLOB` fails.
