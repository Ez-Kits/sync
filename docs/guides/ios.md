---
title: iOS quick start
sidebarTitle: Quick start
description: Build a todo list for iPhone and iPad that works offline, in Swift.
demo: false
---

`EzSync` is a Swift package with the same sync engine as the web client. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your server.

In this guide you build a todo list that works offline, and then sync it. The finished app is in [examples/ios](https://github.com/Ez-Kits/sync/tree/main/examples/ios).

> [!WARNING]
> **The package is not released yet.** Its first version will be 0.5.1, so step 1 fails until then. To try it now, follow the README of the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/ios), which builds the package from the source.

You need iOS 15 or newer, or macOS 12 or newer.

## Step 1: add the package

In Xcode, choose File > Add Package Dependencies and enter `https://github.com/Ez-Kits/sync`. In a package of your own, add it to `Package.swift`:

```swift file=Package.swift
dependencies: [
    .package(url: "https://github.com/Ez-Kits/sync", from: "0.5.1"),
],
targets: [
    .target(name: "MyApp", dependencies: [.product(name: "EzSync", package: "sync")]),
]
```

## Step 2: describe your todos

A **collection** is one kind of record that your app syncs. In Swift it is a `Codable` struct with the collection's name on the server:

```swift file=Todo.swift
import EzSync
import Foundation

struct Todo: SyncRecord, Identifiable, Equatable {
    static let collectionName = "todos"

    var id = UUID().uuidString
    var title: String
    var completed = false
    var updatedAt = Todo.now()

    /// Milliseconds since 1970, as a web app would save it.
    static func now() -> Int { Int(Date().timeIntervalSince1970 * 1000) }
}
```

The key is `id`, unless you [name other fields](../ios/saving-data.md#use-a-key-of-several-fields). The property names must match the ones on the server.

## Step 3: open the client

Open one client when the app starts, and keep it. Show the error when that fails, because the app has no data without it:

```swift file=MyApp.swift
import EzSync
import SwiftUI

@main
struct MyApp: App {
    @State private var client: SyncClient?
    @State private var problem: String?

    var body: some Scene {
        WindowGroup {
            if let client {
                TodoList(client: client)
                    .task { await client.syncWhileVisible() }
            } else if let problem {
                Text("Could not open your data: \(problem)")
            } else {
                ProgressView().task { await open() }
            }
        }
    }

    private func open() async {
        do {
            client = try await SyncClient.open(.file("todos.db"), collections: [Todo.self])
        } catch {
            problem = error.localizedDescription
        }
    }
}
```

`syncWhileVisible()` syncs while the app is on screen and pauses in the background. It has nothing to do yet, since there is no server until step 5.

## Step 4: show and add todos

`observe` gives you every row now, and again after each change:

```swift file=TodoList.swift
import EzSync
import SwiftUI

struct TodoList: View {
    let client: SyncClient
    @State private var todos: [Todo] = []
    @State private var title = ""
    @State private var problem: String?

    var body: some View {
        List {
            TextField("New todo", text: $title).onSubmit(add)
            if let problem { Text(problem) }
            ForEach(todos) { todo in
                Button {
                    var changed = todo
                    changed.completed.toggle()
                    changed.updatedAt = Todo.now()
                    save { [changed] in try await client.update(changed) }
                } label: {
                    Label(todo.title, systemImage: todo.completed ? "checkmark.circle.fill" : "circle")
                }
            }
        }
        .task {
            do {
                for try await rows in client.observe(Todo.self) {
                    todos = rows.sorted { $0.updatedAt > $1.updatedAt }
                }
            } catch { problem = error.localizedDescription }
        }
    }

    private func add() {
        guard !title.isEmpty else { return }
        let todo = Todo(title: title)
        title = ""
        save { try await client.insert(todo) }
    }

    private func save(_ write: @escaping @Sendable () async throws -> Void) {
        Task {
            do { try await write() } catch { problem = error.localizedDescription }
        }
    }
}
```

Run the app, add a few todos, and start it again. They are still there.

## Step 5: sync

The server that comes with Ez Sync runs on Cloudflare: see [Durable Objects](../backends/durable-objects.md). One server can serve your iOS, Android and web apps. For any other backend, [write an adapter](../ios/own-server.md).

Pass the server to `open`, in place of the call in step 3:

```swift {4-8}
client = try await SyncClient.open(
    .file("todos.db"),
    collections: [Todo.self],
    servers: [
        DurableObject(url: URL(string: "https://my-app.example.com/api/sync")!) {
            try await signedInUser.idToken()  // your auth provider
        }
    ]
)
```

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your code throws, Ez Sync tries again later.

Run the app again. The todos that you added before are sent too, and a todo that you add on another device appears by itself.

## Next steps

- [Show data](../ios/reading-data.md): one row, live lists and the first download.
- [Query with SQL](../ios/tables-and-sql.md): sort, filter and join on the device.
- [Save changes](../ios/saving-data.md): several writes at once, or only some fields.
- [Conflicts and rejected writes](../ios/conflicts-and-rejected-writes.md): when the server disagrees.
- [Accounts](../ios/accounts.md): sign in, sign out, and one database for each user.
- [Fix common problems](../ios/testing-and-troubleshooting.md), and test your code.
- [Swift API](../api/swift.md): everything the package exports.
