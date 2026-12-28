---
title: Android
description: Save and sync the data of an Android app, written in Kotlin.
demo: false
---

`ezsync-android` is a Kotlin library with the same sync engine as the web client. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your [Durable Objects server](../backends/durable-objects.md). One server can serve your Android, iOS and web apps.

It needs Android 6 (API level 23) or newer. To use another backend, [write an adapter](#sync-with-your-own-server).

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
            SyncClient.open(this@MyApp, "app.db", listOf(todos, members), listOf(server))
        }
        scope.launch { client.await().syncWhileVisible() }
    }
}
```

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your code throws, Ez Sync tries again later.

Leave out the servers to only store the data on the device.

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
val client = SyncClient.open(context, "app.db", listOf(todos), listOf(server)) { conflict ->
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

## Sync with your own server

Durable Objects are not the only choice. A `SyncAdapter` connects the client to any server, or to an SDK such as Firestore's. You write two functions, and Ez Sync does the rest: it keeps the order, tries again, and finds conflicts.

- `pull` brings the server's changes with `stream.commit`, each time with a checkpoint: a text that says where to go on. It runs while the client syncs, and is cancelled when the client pauses.
- `push` sends writes. When it returns, they count as saved.

The server of this example is the one in [Your own backend](../backends/custom.md#example-a-rest-api): `GET /sync/todos?since=<cursor>` returns the changes after a cursor, and `POST /sync` saves writes.

```kotlin file=RestAdapter.kt
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import org.ezkits.sync.*

class RestAdapter(private val server: String) : SyncAdapter {
    override suspend fun pull(stream: PullStream) {
        val cursors = stream.checkpoints.toMutableMap()
        while (true) {
            for (name in stream.collections) {
                val page = request("/sync/$name?since=${cursors[name].orEmpty()}")
                val changes = page.getValue("changes").jsonArray.map { it.jsonObject }.map { change ->
                    if (change.getValue("deleted").jsonPrimitive.boolean) {
                        RemoteChange.delete(name, change.getValue("id"))
                    } else {
                        RemoteChange.save(name, change.getValue("data").jsonObject)
                    }
                }
                val cursor = page.getValue("cursor").jsonPrimitive.content
                stream.commit(changes, mapOf(name to cursor))
                cursors[name] = cursor
            }
            stream.caughtUp()
            delay(5_000)
        }
    }

    override suspend fun push(batch: PushBatch) {
        val body = buildJsonObject {
            putJsonArray("events") {
                for (write in batch.writes) addJsonObject {
                    put("eventId", write.id)
                    put("collection", write.collection)
                    put("type", write.kind.name.lowercase())
                    put("id", write.key)
                    put("data", write.data ?: JsonNull)
                }
            }
        }
        request("/sync", body)
    }

    private suspend fun request(path: String, body: JsonObject? = null): JsonObject = withContext(Dispatchers.IO) {
        val connection = URI(server + path).toURL().openConnection() as HttpURLConnection
        if (body != null) {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        when (val status = connection.responseCode) {
            200 -> Json.parseToJsonElement(connection.inputStream.reader().use { it.readText() }).jsonObject
            403, 422 -> throw PushRejectedException("The server refused the change ($status)")
            else -> throw IOException("The server answered $status")
        }
    }
}
```

Pass it where the Durable Object was:

```kotlin
SyncClient.open(context, "app.db", listOf(todos, members), listOf(RestAdapter("https://api.example.com")))
```

If your server or SDK calls you when something changes, call `stream.commit` from its listener, from any thread. Then wait with `awaitCancellation()`, and remove the listener in a `finally`. Report an error of the listener with `stream.fail(error)`.

A few rules keep the data right:

- **Start from the checkpoints** that `pull` gets. It runs again after every pause and every error.
- **Accept a write twice.** After a network error, the same writes come again. `write.id` stays the same, so your server can skip one that it has.
- **Refuse only for good.** `PushRejectedException` sets a write aside. Any other error sends it again later, which is right for a lost connection or an expired token.
- **Turn on `keepsRevisions`** if your server counts the writes of each record. Every write then has a `rev`, and `PushConflictException` reports that another device was first.

## Use several servers

A server can sync some of the collections. One without a list syncs all the others:

```kotlin
val servers = listOf(
    RestAdapter("https://api.example.com"),
    DurableObject("https://my-app.example.com/api/sync", collections = listOf(todos)) { signedInUser.idToken() },
)
```

In your own adapter, override `collections`. A collection that no server syncs stays on the device.

## Good to know

- **No sync in the background.** Writes made before the app left the screen are safe, and are sent when it is open again.
- **One client per file.** Opening a file twice throws an error, so open it in your `Application` and not in an activity.
- **One file per user.** When another user signs in, call `client.close()`, and open a client with another file name.
- **Large numbers.** Whole numbers are exact up to 2⁵³. Keep larger ones as text.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/android) and the [API reference](../api/kotlin.md).
