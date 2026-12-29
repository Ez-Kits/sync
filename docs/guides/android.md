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

A collection is a class with the collection's name on the server. Without tables of your own, rows are kept as JSON. To query them with SQL, [put them in tables](#query-your-rows-with-sql).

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

Rows come in the order of their keys. Sort and filter them in Kotlin, or [with SQL](#query-your-rows-with-sql). To read once, use `all` or `get`:

```kotlin
val list = client.collection(todos).all()
val todo = client.collection(todos).get("todo-1")
```

## Query your rows with SQL

Sorting and filtering in Kotlin reads every row each time. For more than a few thousand rows, or to join collections, give the collection a table, with a column for each property:

```kotlin
val todos = syncCollection<Todo>("todos", table = "todos")
```

Create the table with a migration when you open the client:

```kotlin {6-15}
val client = SyncClient.open(
    context,
    "app.db",
    listOf(todos),
    listOf(server),
    migrations = listOf(
        """
        CREATE TABLE todos (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            done INTEGER NOT NULL,
            note TEXT
        )
        """,
    ),
)
```

Booleans are stored as `0` and `1`, and lists and nested classes as JSON text. They come back as the types of your class.

`query` runs a `SELECT`. `liveQuery` runs it again after each change to the collections you list, from this device or another one:

```kotlin
val open = client.query<Todo>("SELECT * FROM todos WHERE done = ?", false)

val live = client.liveQuery(todos) {
    query<Todo>("SELECT * FROM todos WHERE NOT done ORDER BY title")
}
live.collect { list -> show(list) }
```

List every collection that the query reads. The `Flow` leaves out a result that equals the one before. A row can be any `@Serializable` class with properties named like the columns, such as one for a count or a join.

Each migration runs once per database, in order. To change a table later, add one at the end, such as `"ALTER TABLE todos ADD COLUMN due TEXT"`. Never edit or remove one that users already ran. A collection that had no table before moves its rows there by itself.

Do not use foreign keys between synced tables. Their rows can arrive in any order.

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

The server of this example is the one in [Your own backend](../backends/custom.md): `GET /sync/todos?since=<cursor>` returns the changes after a cursor, and `POST /sync` saves writes.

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

## Keep the data in your own database

If your app already uses [Room](https://developer.android.com/training/data-storage/room) or another SQLite library, the client can keep everything in that database. Sync writes then go through your library, so its queries and flows see them.

A `DatabaseAdapter` runs the client's SQL in a transaction of your library. This one is for Room 3:

```kotlin file=RoomAdapter.kt
import androidx.room3.PooledConnection
import androidx.room3.RoomDatabase
import androidx.room3.immediateTransaction
import androidx.room3.useWriterConnection
import androidx.sqlite.SQLITE_DATA_FLOAT
import androidx.sqlite.SQLITE_DATA_INTEGER
import androidx.sqlite.SQLITE_DATA_NULL
import androidx.sqlite.SQLiteStatement
import org.ezkits.sync.DatabaseAdapter
import org.ezkits.sync.DatabaseTransaction

class RoomAdapter(private val database: RoomDatabase) : DatabaseAdapter {
    override suspend fun transaction(work: suspend (DatabaseTransaction) -> Unit) {
        database.useWriterConnection { connection ->
            connection.immediateTransaction { work(RoomTransaction(this)) }
        }
        database.invalidationTracker.refreshAsync()
    }
}

private class RoomTransaction(private val connection: PooledConnection) : DatabaseTransaction {
    override suspend fun execute(sql: String, arguments: List<Any?>) {
        query(sql, arguments)
    }

    override suspend fun query(sql: String, arguments: List<Any?>): List<List<Any?>> =
        connection.usePrepared(sql) { statement ->
            arguments.forEachIndexed { index, value -> statement.bind(index + 1, value) }
            buildList {
                while (statement.step()) add(List(statement.getColumnCount(), statement::value))
            }
        }
}

private fun SQLiteStatement.bind(index: Int, value: Any?) = when (value) {
    null -> bindNull(index)
    is Long -> bindLong(index, value)
    is Double -> bindDouble(index, value)
    else -> bindText(index, value as String)
}

private fun SQLiteStatement.value(index: Int): Any? = when (getColumnType(index)) {
    SQLITE_DATA_NULL -> null
    SQLITE_DATA_INTEGER -> getLong(index)
    SQLITE_DATA_FLOAT -> getDouble(index)
    else -> getText(index)
}
```

Your entity is also the collection's row, and Room creates its table:

```kotlin file=Todo.kt
@Entity(tableName = "todos")
@Serializable
data class Todo(@PrimaryKey val id: String, val title: String, val done: Boolean = false)

val todos = syncCollection<Todo>("todos", table = "todos")
```

Pass the adapter instead of a file. The bundled driver brings a SQLite that is new enough on every Android version:

```kotlin
val database = Room.databaseBuilder<AppDatabase>(context, "app.db")
    .setDriver(BundledSQLiteDriver())
    .build()

val client = SyncClient.open(RoomAdapter(database), listOf(todos), listOf(server))
```

Read with your DAOs. A DAO's `Flow` sees what sync brings, and so does a live query:

```kotlin
val live = client.liveQuery(todos) { database.todos().open() }
```

`client.query` is only for the client's own database. A few rules keep the data right:

- **Create the tables first**, with your library's migrations. The client only creates its own, whose names start with `ez_sync_`.
- **Write synced tables through the client.** A change that you make with Room directly is saved, but never sent. Other tables are yours.
- **Do not drop tables to migrate**, as `fallbackToDestructiveMigration` does. The client would still count the lost rows as downloaded, and not ask for them again. Delete the whole file instead.
- **Use `runBlocking` for blocks that cannot suspend**, such as a `transaction { }` of SQLDelight: `transaction { runBlocking { work(...) } }`.

Each row costs a few calls between the engine and your library, so a large first download takes longer than in the client's own database.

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
- **No binary columns.** Rows sync as JSON, so a query that returns a `BLOB` fails.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/android) and the [API reference](../api/kotlin.md).
