---
title: iOS
description: Save and sync the data of an iPhone or iPad app, written in Swift.
demo: false
---

`EzSync` is a Swift package with the same sync engine as the web client. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your [Durable Objects server](../backends/durable-objects.md). One server can serve your iOS, Android and web apps.

It needs iOS 15 or newer, or macOS 12 or newer. Durable Objects are the only backend for now.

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

A collection is a `Codable` struct with the collection's name on the server. You do not create tables on the device.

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
        server: DurableObject(url: URL(string: "https://my-app.example.com/api/sync")!) {
            try await signedInUser.idToken()  // your auth provider
        }
    )
}
```

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your code throws, Ez Sync tries again later.

Leave out `server` to only store the data on the device.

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

Rows come in the order of their keys, so sort and filter them in Swift. To read once, use `all` or `get`:

```swift
let todos = try await client.all(Todo.self)
let todo = try await client.get(Todo.self, key: "todo-1")
```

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
    server: server,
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

## Good to know

- **No sync in the background.** iOS suspends apps that are not on screen. Writes made before that are safe, and are sent when the app is open again.
- **One client per file.** Opening a file twice throws an error. An app extension runs on its own, so do not open the same file from a widget.
- **One file per user.** When another user signs in, `await client.close()`, and open a client with another file name.
- **Large numbers.** Whole numbers are exact up to 2⁵³. Keep larger ones as text.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/ios) and the [API reference](../api/swift.md).
