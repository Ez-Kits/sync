---
title: Save changes on iOS
sidebarTitle: Save changes
description: Insert, update and delete rows, alone or together.
---

A write is saved on the device right away, also without a network. Ez Sync sends it when it can.

## Save one row

```swift
var todo = Todo(title: "Buy milk")
try await client.insert(todo)

todo.completed = true
todo.updatedAt = Todo.now()
try await client.update(todo)

try await client.delete(todo)
```

Inserting a row whose key exists replaces that row. Each call throws a `SyncError` when the row could not be saved, such as when a column of [its table](tables-and-sql.md) may not be empty. A server that cannot be reached is not an error here.

## Change only some fields

`update` sends the whole row. If two devices may change different fields of the same row, send only the fields you changed, with the key:

```swift
struct Completed: Encodable { var id: String; var completed: Bool; var updatedAt: Int }
try await client.update(Todo.self, fields: Completed(id: todo.id, completed: true, updatedAt: Todo.now()))
```

## Save several rows together

Put them in one `write`. If one fails, none is saved:

```swift
try await client.write {
    try $0.insert(Todo(title: "Buy milk"))
    try $0.insert(Todo(title: "Buy bread"))
    try $0.delete(oldTodo)
}
```

## Use a key of several fields

The key is `id`, unless you say otherwise. For a composite key, name its fields:

```swift file=Member.swift
struct Member: SyncRecord {
    static let collectionName = "members"
    static let primaryKey = ["groupId", "userId"]

    var groupId: String
    var userId: String
    var role: String

    struct Key: Encodable { var groupId: String; var userId: String }
}

let member = try await client.get(Member.self, key: Member.Key(groupId: "home", userId: "ana"))
```

## Which values you can save

Rows sync as JSON.

- A `Date` is saved as ISO 8601 text, such as `2026-12-28T09:30:00.000Z`. If your server keeps a time as a number, use an `Int`, as `updatedAt` does.
- Whole numbers are exact up to 2⁵³. Keep larger ones as text.
- A property that is `nil` is saved as `null`.
