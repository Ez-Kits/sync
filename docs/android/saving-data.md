---
title: Save changes on Android
sidebarTitle: Save changes
description: Insert, update and delete rows, alone or together.
---

A write is saved on the device right away, also without a network. Ez Sync sends it when it can.

## Save one row

```kotlin
val rows = client.collection(todos)
val todo = Todo(title = "Buy milk")

rows.insert(todo)
rows.update(todo.copy(completed = true, updatedAt = System.currentTimeMillis()))
rows.delete(todo)
```

Inserting a row whose key exists replaces that row. Each call throws a `SyncException` when the row could not be saved, such as when a column of [its table](tables-and-sql.md) may not be empty. A server that cannot be reached is not an error here.

## Change only some fields

`update` sends the whole row. If two devices may change different fields of the same row, send only the fields you changed, with the key:

```kotlin
rows.updateFields(buildJsonObject {
    put("id", todo.id)
    put("completed", true)
    put("updatedAt", System.currentTimeMillis())
})
```

`buildJsonObject` and `put` are in `kotlinx.serialization.json`.

## Save several rows together

Put them in one `write`. If one fails, none is saved:

```kotlin
client.write {
    insert(todos, Todo(title = "Buy milk"))
    insert(todos, Todo(title = "Buy bread"))
    delete(todos, oldTodo)
}
```

## Use a key of several fields

The key is `id`, unless you say otherwise. For a composite key, name its fields:

```kotlin file=Member.kt
@Serializable
data class Member(val groupId: String, val userId: String, val role: String)

val members = syncCollection<Member>("members", "groupId", "userId")
```

`get` and `deleteByKey` then take an object with these fields:

```kotlin
val key = buildJsonObject {
    put("groupId", "home")
    put("userId", "ana")
}
val member = client.collection(members).get(key)
```

## Which values you can save

Rows sync as JSON.

- Save a time as a number, as `updatedAt` does, or as text.
- Whole numbers are exact up to 2⁵³. Keep larger ones as text.
- A property that is `null` is saved as `null`.
