---
title: Android
description: Save and sync the data of an Android app, written in Kotlin.
demo: false
---

`ezsync-android` is a Kotlin library with the same sync engine as the web client. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your [Durable Objects server](../backends/durable-objects.md). One server can serve your Android, iOS and web apps.

It needs Android 6 (API level 23) or newer. Durable Objects are the only backend for now.

## Add the library

Your rows are `@Serializable` classes, so you also need the Kotlin serialization plugin. Give it the version of Kotlin that your project uses:

```kotlin file=app/build.gradle.kts
plugins {
    kotlin("plugin.serialization") version "2.5.0"
}

dependencies {
    implementation("org.ez-kits:ezsync-android:0.5.1")
}
```

The library needs Kotlin 2.4 or newer. Version 9.5 and older of the Android Gradle plugin come with Kotlin 2.2, so choose a newer one in your top-level build file:

```kotlin file=build.gradle.kts
buildscript {
    dependencies {
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0")
    }
}
```

## Describe your collections

A collection is a class with the collection's name on the server. You do not create tables on the device.

```kotlin file=Todo.kt
import kotlinx.serialization.Serializable
import org.ezkits.sync.syncCollection
import java.util.UUID

@Serializable
data class Todo(
    val id: String = UUID.randomUUID().toString(),
    val title: String,
    val done: Boolean = false,
    val note: String? = null,
)

val todos = syncCollection<Todo>("todos")
```

The key is `id`, unless you say otherwise. For a composite key, name its fields:

```kotlin file=Member.kt
@Serializable
data class Member(val groupId: String, val userId: String, val role: String)

val members = syncCollection<Member>("members", "groupId", "userId")
```

The property names must match the ones on the server.

## Open the client

Open one client in your `Application`, and keep it. `syncWhileVisible()` syncs while the app is on screen and pauses in the background:

```kotlin file=MyApp.kt
import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import org.ezkits.sync.DurableObject
import org.ezkits.sync.SyncClient
import org.ezkits.sync.open
import org.ezkits.sync.syncWhileVisible

class MyApp : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    lateinit var client: Deferred<SyncClient>

    override fun onCreate() {
        super.onCreate()
        client = scope.async {
            val server = DurableObject("https://my-app.example.com/api/sync") {
                signedInUser.idToken() // your auth provider
            }
            SyncClient.open(this@MyApp, "app.db", listOf(todos, members), server)
        }
        scope.launch { client.await().syncWhileVisible() }
    }
}
```

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your code throws, Ez Sync tries again later.

Leave out `server` to only store the data on the device.

## Show rows that stay up to date

`observe()` gives you every row now, and again after each change, from this device or another one. In Jetpack Compose:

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

Rows come in the order of their keys, so sort and filter them in Kotlin. To read once, use `all` or `get`:

```kotlin
val list = client.collection(todos).all()
val todo = client.collection(todos).get("todo-1")
```

## Save changes

A write is saved on the device right away, also without a network. Ez Sync sends it when it can.

```kotlin
val rows = client.collection(todos)
val todo = Todo(title = "Buy milk")

rows.insert(todo)
rows.update(todo.copy(done = true))
rows.delete(todo)
```

To save several writes together, put them in one `write`. If one fails, none is saved:

```kotlin
client.write {
    insert(members, Member("home", "ana", role = "owner"))
    insert(todos, Todo(title = "Invite Ben"))
}
```

`update` sends the whole row. If two devices may change different fields of the same row, send only the fields you changed, with the key:

```kotlin
rows.updateFields(buildJsonObject {
    put("id", todo.id)
    put("done", true)
})
```

## Decide conflicts

A conflict is a record that changed on the server while this device had its own unsent change. The local change wins, unless you pass a `resolver`:

```kotlin
val client = SyncClient.open(context, "app.db", listOf(todos), server) { conflict ->
    val mine = conflict.local(todos)
    val theirs = conflict.remote(todos)
    if (mine == null || theirs == null) {
        Resolution.Remote
    } else {
        Resolution.merge(todos, mine.copy(done = mine.done || theirs.done))
    }
}
```

Return `Resolution.Local`, `Resolution.Remote` or `Resolution.merge(collection, row)`. The resolver runs while the database is locked, so do not use the client in it. With several collections, check `conflict.collection` first.

## Show what is waiting, and what was refused

`pendingWrites` counts the writes that the server does not have yet:

```kotlin
client.pendingWrites.collect { count ->
    status = if (count == 0L) "Everything is synced" else "$count waiting to sync"
}
```

A write that the server refuses for good is set aside, so that other records keep syncing:

```kotlin
client.events.collect { event ->
    if (event is SyncEvent.WriteRejected) {
        Log.w("todos", "The server refused a change to ${event.collection}: ${event.reason}")
        client.discard(event.writeId)
    }
}
```

`discard` stops sending it. The row on the device keeps its value until you change it. To send refused writes again, such as after the user signed in, call `client.retryRejected()`.

## Good to know

- **No sync in the background.** Writes made before the app left the screen are safe, and are sent when it is open again.
- **One client per file.** Opening a file twice throws an error, so open it in your `Application` and not in an activity.
- **One file per user.** When another user signs in, call `client.close()`, and open a client with another file name.
- **Large numbers.** Whole numbers are exact up to 2⁵³. Keep larger ones as text.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/android) and the [API reference](../api/kotlin.md).
