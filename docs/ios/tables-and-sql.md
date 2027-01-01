---
title: Query with SQL on iOS
sidebarTitle: Query with SQL
description: Keep a collection in a table, and sort, filter and join it with SQL.
---

Without a table, Ez Sync keeps rows as JSON, and you sort and filter them in Swift. That reads every row each time. For more than a few thousand rows, or to join collections, give the collection a table.

## Give the collection a table

Name the table in `table`:

```swift file=Todo.swift {6}
import EzSync
import Foundation

struct Todo: SyncRecord, Identifiable, Equatable {
    static let collectionName = "todos"
    static let table: SyncTable? = "todos"

    var id = UUID().uuidString
    var title: String
    var completed = false
    var updatedAt = Todo.now()

    static func now() -> Int { Int(Date().timeIntervalSince1970 * 1000) }
}
```

Create it with a migration when you open the client, with a column for each property:

```swift {4-13}
let client = try await SyncClient.open(
    .file("todos.db"),
    collections: [Todo.self],
    migrations: [
        """
        CREATE TABLE todos (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            completed BOOLEAN NOT NULL,
            updatedAt INTEGER NOT NULL
        )
        """
    ],
    servers: [server]
)
```

SQLite has no type for `Bool` or arrays. Declare those columns as `BOOLEAN` and `JSON`, so that they come back right. A property such as `var tags: [String]` needs a column `tags JSON NOT NULL`.

A collection that had no table before moves its rows there by itself.

## Run a query

`query` runs a `SELECT`. `liveQuery` runs it again after each change to the collections you list, from this device or another one:

```swift
let open = try await client.query(Todo.self, "SELECT * FROM todos WHERE completed = ?", [false])

let live = client.liveQuery([Todo.self]) { client in
    try await client.query(Todo.self, "SELECT * FROM todos WHERE NOT completed ORDER BY updatedAt DESC")
}
for try await todos in live { self.todos = todos }
```

List every collection that the query reads. If the result is `Equatable`, you only get it when it changed.

A row can be any `Decodable` type with properties named like the columns, such as a struct for a count or a join:

```swift
struct Count: Decodable { var total: Int }
let counts = try await client.query(Count.self, "SELECT COUNT(*) AS total FROM todos")
```

## Change a table later

Each migration runs once per database, in order. Add a new one at the end, and never edit or remove one that users already ran:

```swift
migrations: [
    createTodos,
    "ALTER TABLE todos ADD COLUMN note TEXT",
]
```

## Rules for tables

- **Queries only read.** Save changes [through the client](saving-data.md), so that they sync.
- **No foreign keys between synced tables.** Their rows can arrive in any order, and SQLite would refuse a todo that comes before its list. Join on the id instead.
- **No binary columns.** Rows sync as JSON, so a query that returns a `BLOB` fails.
