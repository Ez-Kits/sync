---
title: Show data on iOS
sidebarTitle: Show data
description: Read rows once or live, and show the first download.
---

## Read every row, live

`observe` gives you every row now, and again after each change, from this device or another one:

```swift file=TodoList.swift
struct TodoList: View {
    let client: SyncClient
    @State private var todos: [Todo] = []
    @State private var problem: String?

    var body: some View {
        List(todos) { todo in
            Text(todo.title)
        }
        .overlay { if let problem { Text(problem) } }
        .task {
            do {
                for try await rows in client.observe(Todo.self) { todos = rows }
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}
```

SwiftUI cancels the `.task` when the view goes away, and that ends the stream. Rows come in the order of their keys. Sort and filter them in Swift, or [with SQL](tables-and-sql.md).

## Read one row, live

With a `key`, you follow one row. It is `nil` while there is none:

```swift
for try await todo in client.observe(Todo.self, key: "todo-1") {
    title = todo?.title ?? "Deleted"
}
```

## Read once

```swift
let todos = try await client.all(Todo.self)
let todo = try await client.get(Todo.self, key: "todo-1")
```

## Show the first download

On a new device, the list is empty until the first rows arrive. `pullState` tells an empty list from one that is still loading:

```swift
for await state in client.pullState(of: Todo.self) {
    if !state.isAvailable {
        status = "Loading"
    } else if let total = state.total, !state.isCaughtUp {
        status = "Downloaded \(state.pulled) of \(total)"
    } else {
        status = ""
    }
}
```

`isAvailable` stays `true` on later starts, also offline, because the data is on the device. Do not wait for `isCaughtUp` before you show the rows: it needs a connection.
