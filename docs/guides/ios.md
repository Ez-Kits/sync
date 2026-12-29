---
title: iOS
description: Save and sync the data of an iPhone or iPad app, written in Swift.
demo: false
---

`EzSync` is a Swift package with the same sync engine as the web client. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your [Durable Objects server](../backends/durable-objects.md). One server can serve your iOS, Android and web apps.

It needs iOS 15 or newer, or macOS 12 or newer. To use another backend, [write an adapter](#sync-with-your-own-server).

## Add the package

In Xcode, choose File > Add Package Dependencies and enter `https://github.com/Ez-Kits/sync`. In a package of your own, add it to `Package.swift`:

```swift file=Package.swift
dependencies: [
    .package(url: "https://github.com/Ez-Kits/sync", from: "0.5.1"),
],
targets: [
    .target(name: "MyApp", dependencies: [.product(name: "EzSync", package: "sync")]),
]
```

## Describe your collections

A collection is a `Codable` struct with the collection's name on the server. Without tables of your own, rows are kept as JSON. To query them with SQL, [put them in tables](#query-your-rows-with-sql).

```swift file=Todo.swift
import EzSync
import Foundation

struct Todo: SyncRecord, Identifiable {
    static let collectionName = "todos"

    var id = UUID().uuidString
    var title: String
    var done = false
    var due: Date?
}
```

The key is `id`, unless you say otherwise. For a composite key, name its fields:

```swift file=Member.swift
struct Member: SyncRecord {
    static let collectionName = "members"
    static let primaryKey = ["groupId", "userId"]

    var groupId: String
    var userId: String
    var role: String
}
```

The property names must match the ones on the server. A `Date` is saved as ISO 8601 text, such as `2026-12-28T09:30:00.000Z`. If your server keeps a time as a number, use an `Int`.

## Open the client

Open one client when the app starts, and keep it. `syncWhileVisible()` syncs while the app is on screen and pauses in the background:

```swift file=MyApp.swift
import EzSync
import SwiftUI

@main
struct MyApp: App {
    @State private var client: SyncClient?

    var body: some Scene {
        WindowGroup {
            if let client {
                TodoList(client: client)
                    .task { await client.syncWhileVisible() }
            } else {
                ProgressView().task { client = try? await openClient() }
            }
        }
    }
}

func openClient() async throws -> SyncClient {
    try await SyncClient.open(
        .file("app.db"),
        collections: [Todo.self, Member.self],
        servers: [
            DurableObject(url: URL(string: "https://my-app.example.com/api/sync")!) {
                try await signedInUser.idToken()  // your auth provider
            }
        ]
    )
}
```

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your code throws, Ez Sync tries again later.

Leave out `servers` to only store the data on the device.

## Show rows that stay up to date

`observe` gives you every row now, and again after each change, from this device or another one:

```swift file=TodoList.swift
struct TodoList: View {
    let client: SyncClient
    @State private var todos: [Todo] = []

    var body: some View {
        List(todos) { todo in
            Text(todo.title)
        }
        .task {
            do {
                for try await rows in client.observe(Todo.self) { todos = rows }
            } catch {
                print("Could not read the todos: \(error)")
            }
        }
    }
}
```

Rows come in the order of their keys. Sort and filter them in Swift, or [with SQL](#query-your-rows-with-sql). To read once, use `all` or `get`:

```swift
let todos = try await client.all(Todo.self)
let todo = try await client.get(Todo.self, key: "todo-1")
```

## Query your rows with SQL

Sorting and filtering in Swift reads every row each time. For more than a few thousand rows, or to join collections, give the collection a table. Name it in `table`, with a column for each property:

```swift file=Todo.swift {6}
import EzSync
import Foundation

struct Todo: SyncRecord, Identifiable, Equatable {
    static let collectionName = "todos"
    static let table: SyncTable? = "todos"

    var id = UUID().uuidString
    var title: String
    var done = false
    var tags: [String] = []
}
```

Create the table with a migration when you open the client:

```swift {4-13}
let client = try await SyncClient.open(
    .file("app.db"),
    collections: [Todo.self],
    migrations: [
        """
        CREATE TABLE todos (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            done BOOLEAN NOT NULL,
            tags JSON NOT NULL
        )
        """
    ],
    servers: [server]
)
```

SQLite has no type for `Bool` or arrays. Declare those columns as `BOOLEAN` and `JSON`, so that they come back right.

`query` runs a `SELECT`. `liveQuery` runs it again after each change to the collections you list, from this device or another one:

```swift
let open = try await client.query(Todo.self, "SELECT * FROM todos WHERE done = ?", [false])

let live = client.liveQuery([Todo.self]) { client in
    try await client.query(Todo.self, "SELECT * FROM todos WHERE NOT done ORDER BY title")
}
for try await todos in live { self.todos = todos }
```

List every collection that the query reads. If the result is `Equatable`, you only get it when it changed. A row can be any `Decodable` type with properties named like the columns, such as a struct for a count or a join.

Each migration runs once per database, in order. To change a table later, add one at the end, such as `"ALTER TABLE todos ADD COLUMN note TEXT"`. Never edit or remove one that users already ran. A collection that had no table before moves its rows there by itself.

Do not use foreign keys between synced tables. Their rows can arrive in any order.

## Save changes

A write is saved on the device right away, also without a network. Ez Sync sends it when it can.

```swift
var todo = Todo(title: "Buy milk")
try await client.insert(todo)

todo.done = true
try await client.update(todo)

try await client.delete(todo)
```

To save several writes together, put them in one `write`. If one fails, none is saved:

```swift
try await client.write {
    try $0.insert(Member(groupId: "home", userId: "ana", role: "owner"))
    try $0.insert(Todo(title: "Invite Ben"))
}
```

`update` sends the whole row. If two devices may change different fields of the same row, send only the fields you changed, with the key:

```swift
struct Done: Encodable { var id: String; var done: Bool }
try await client.update(Todo.self, fields: Done(id: todo.id, done: true))
```

## Decide conflicts

A conflict is a record that changed on the server while this device had its own unsent change. The local change wins, unless you pass a `resolver`:

```swift
let client = try await SyncClient.open(
    .file("app.db"),
    collections: [Todo.self],
    servers: [server],
    resolver: { conflict in
        guard var mine = try conflict.localRow(Todo.self),
            let theirs = try conflict.remoteRow(Todo.self)
        else { return .remote }
        mine.done = mine.done || theirs.done
        return .merge(mine)
    }
)
```

Return `.local`, `.remote` or `.merge(row)`. The resolver runs while the database is locked, so do not use the client in it.

## Show what is waiting, and what was refused

`pendingWrites` counts the writes that the server does not have yet:

```swift
for try await count in client.pendingWrites {
    status = count == 0 ? "Everything is synced" : "\(count) waiting to sync"
}
```

A write that the server refuses for good is set aside, so that other records keep syncing:

```swift
for await event in client.events {
    if case .writeRejected(let writeID, let collection, let reason) = event {
        print("The server refused a change to \(collection): \(reason)")
        try await client.discard(writeID)
    }
}
```

`discard` stops sending it. The row on the device keeps its value until you change it. To send refused writes again, such as after the user signed in, call `client.retryRejected()`.

## Sync with your own server

Durable Objects are not the only choice. A `SyncAdapter` connects the client to any server, or to an SDK such as Firestore's. You write two functions, and Ez Sync does the rest: it keeps the order, tries again, and finds conflicts.

- `pull` brings the server's changes with `stream.commit`, each time with a checkpoint: a text that says where to go on. It runs while the client syncs, and its task is cancelled when the client pauses.
- `push` sends writes. When it returns, they count as saved.

The server of this example is the one in [Your own backend](../backends/custom.md): `GET /sync/todos?since=<cursor>` returns the changes after a cursor, and `POST /sync` saves writes.

```swift file=RestAdapter.swift
import EzSync
import Foundation

struct RestAdapter: SyncAdapter {
    let server: String  // such as "https://api.example.com"

    struct Page: Decodable {
        struct Change: Decodable { var id: String; var deleted: Bool; var data: Todo? }
        var changes: [Change]
        var cursor: String
    }

    func pull(_ stream: PullStream) async throws {
        var cursor = stream.checkpoints["todos"] ?? ""
        while true {
            let data = try await send(URLRequest(url: URL(string: "\(server)/sync/todos?since=\(cursor)")!))
            let page = try JSONDecoder().decode(Page.self, from: data)
            let changes = try page.changes.map { change in
                if let todo = change.data, !change.deleted { return try RemoteChange.save(todo) }
                return try RemoteChange.delete(Todo.self, key: change.id)
            }
            try stream.commit(changes, checkpoints: ["todos": page.cursor])
            stream.caughtUp()
            cursor = page.cursor
            try await Task.sleep(nanoseconds: 5_000_000_000)
        }
    }

    func push(_ batch: PushBatch) async throws {
        let events = batch.writes.map { write in
            """
            {"eventId":"\(write.id)","collection":"\(write.collection)","type":"\(write.kind)",\
            "id":\(write.keyJSON),"data":\(write.json ?? "null")}
            """
        }
        var request = URLRequest(url: URL(string: "\(server)/sync")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{\"events\":[\(events.joined(separator: ","))]}".utf8)
        _ = try await send(request)
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: return data
        case 403, 422: throw PushError.rejected(reason: "The server refused the change")
        default: throw URLError(.badServerResponse)
        }
    }
}
```

Pass it where the Durable Object was:

```swift
let client = try await SyncClient.open(
    .file("app.db"),
    collections: [Todo.self],
    servers: [RestAdapter(server: "https://api.example.com")]
)
```

If your server or SDK calls you when something changes, call `stream.commit` from its listener, from any thread. Keep `pull` running until its task is cancelled, and remove the listener then. Report an error of the listener with `stream.fail(error)`.

A few rules keep the data right:

- **Start from the checkpoints** that `pull` gets. It runs again after every pause and every error.
- **Accept a write twice.** After a network error, the same writes come again. `write.id` stays the same, so your server can skip one that it has.
- **Refuse only for good.** `PushError.rejected` sets a write aside. Any other error sends it again later, which is right for a lost connection or an expired token.
- **Turn on `keepsRevisions`** if your server counts the writes of each record. Every write then has a `rev`, and `PushError.conflict` reports that another device was first.

## Keep the data in your own database

If your app already uses [GRDB](https://github.com/groue/GRDB.swift) or another SQLite library, the client can keep everything in that database. Sync writes then go through your library, so its queries and observations see them.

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

Pass it instead of a file. Every collection names its table, as above:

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
    try await database.read { db in try Todo.order(Column("title")).fetchAll(db) }
}
```

`client.query` is only for the client's own database. A few rules keep the data right:

- **Create the tables first**, with your library's migrations. The client only creates its own, whose names start with `ez_sync_`.
- **Write synced tables through the client.** A change that you make with GRDB directly is saved, but never sent. Other tables are yours.
- **Do not drop tables to migrate**, as `eraseDatabaseOnSchemaChange` does. The client would still count the lost rows as downloaded, and not ask for them again. Delete the whole file instead.
- **Name the columns that hold arrays.** GRDB declares them as text, so write `SyncTable("todos", json: ["tags"])`.

Each row costs a few calls between the engine and your library, so a large first download takes longer than in the client's own database.

## Use several servers

A server can sync some of the collections. One without a list syncs all the others:

```swift
let servers: [any SyncServer] = [
    RestAdapter(server: "https://api.example.com"),
    DurableObject(url: url, collections: [Member.self]) { try await signedInUser.idToken() },
]
```

In your own adapter, add a `collections` property. A collection that no server syncs stays on the device.

## Good to know

- **No sync in the background.** iOS suspends apps that are not on screen. Writes made before that are safe, and are sent when the app is open again.
- **One client per file.** Opening a file twice throws an error. An app extension runs on its own, so do not open the same file from a widget.
- **One file per user.** When another user signs in, `await client.close()`, and open a client with another file name.
- **Large numbers.** Whole numbers are exact up to 2⁵³. Keep larger ones as text.
- **No binary columns.** Rows sync as JSON, so a query that returns a `BLOB` fails.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/ios) and the [API reference](../api/swift.md).
