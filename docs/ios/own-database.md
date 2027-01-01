---
title: Your own database on iOS
sidebarTitle: Your own database
description: Keep synced rows in the SQLite database that your app already has.
---

If your app already uses [GRDB](https://github.com/groue/GRDB.swift) or another SQLite library, the client can keep everything in that database. Sync writes then go through your library, so its queries and observations see them.

## Write the adapter

A `DatabaseAdapter` runs the client's SQL in a transaction of your library. This one is for GRDB 7:

```swift file=GRDBAdapter.swift
import EzSync
import GRDB

struct GRDBAdapter: DatabaseAdapter {
    let database: any DatabaseWriter

    func transaction(_ work: @escaping @Sendable (any DatabaseTransaction) throws -> Void) async throws {
        try await database.write { try work(GRDBTransaction(database: $0)) }
    }
}

struct GRDBTransaction: DatabaseTransaction {
    let database: Database

    func execute(_ sql: String, _ arguments: [SQLValue]) throws {
        try database.execute(sql: sql, arguments: StatementArguments(arguments.map(\.grdb)))
    }

    func query(_ sql: String, _ arguments: [SQLValue]) throws -> [[SQLValue]] {
        try Row.fetchAll(database, sql: sql, arguments: StatementArguments(arguments.map(\.grdb)))
            .map { row in row.databaseValues.map { SQLValue(grdb: $0) } }
    }
}

extension SQLValue {
    init(grdb value: DatabaseValue) {
        switch value.storage {
        case .int64(let number): self = .integer(number)
        case .double(let number): self = .real(number)
        case .string(let text): self = .text(text)
        case .null, .blob: self = .null
        }
    }

    var grdb: DatabaseValue {
        switch self {
        case .null: .null
        case .integer(let number): number.databaseValue
        case .real(let number): number.databaseValue
        case .text(let text): text.databaseValue
        }
    }
}
```

## Use it

Pass it instead of a file. Every collection [names its table](tables-and-sql.md#give-the-collection-a-table):

```swift
let database = try DatabasePool(path: path)
try migrator.migrate(database)  // creates the todos table

let client = try await SyncClient.open(
    GRDBAdapter(database: database),
    collections: [Todo.self],
    servers: [server]
)
```

Read with GRDB, such as with `ValueObservation`, or in a live query:

```swift
let live = client.liveQuery([Todo.self]) { _ in
    try await database.read { db in try Todo.order(Column("updatedAt").desc).fetchAll(db) }
}
```

## Rules

`client.query` is only for the client's own database.

- **Create the tables first**, with your library's migrations. The client only creates its own, whose names start with `ez_sync_`.
- **Write synced tables through the client.** A change that you make with GRDB directly is saved, but never sent. Other tables are yours.
- **Do not drop tables to migrate**, as `eraseDatabaseOnSchemaChange` does. The client would still count the lost rows as downloaded, and not ask for them again. Delete the whole file instead.
- **Name the columns that hold arrays.** GRDB declares them as text, so write `SyncTable("todos", json: ["tags"])`.

Each row costs a few calls between the engine and your library, so a large first download takes longer than in the client's own database.
