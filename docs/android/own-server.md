---
title: Your own server on Android
sidebarTitle: Your own server
description: Connect the client to any server with two functions in Kotlin.
---

Durable Objects are not the only choice. A `SyncAdapter` connects the client to any server, or to an SDK such as Firestore's. You write two functions, and Ez Sync does the rest: it keeps the order, tries again, and finds conflicts.

- `pull` brings the server's changes with `stream.commit`, each time with a checkpoint: a text that says where to go on. It runs while the client syncs, and is cancelled when the client pauses.
- `push` sends writes. When it returns, they count as saved.

## An adapter for a REST API

This adapter talks to the server in [A small server](../backends/rest-server.md), which you can run and change. `GET /sync/todos?since=<cursor>` returns the changes after a cursor, and `POST /sync` saves writes.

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

## Use it

Pass it where the Durable Object was:

```kotlin
SyncClient.open(context, "todos.db", listOf(todos), listOf(RestAdapter("https://api.example.com")))
```

## When your server calls you

If your server or SDK calls you when something changes, call `stream.commit` from its listener, from any thread. Then wait with `awaitCancellation()`, and remove the listener in a `finally`. Report an error of the listener with `stream.fail(error)`.

## Rules

- **Start from the checkpoints** that `pull` gets. It runs again after every pause and every error.
- **Accept a write twice.** After a network error, the same writes come again. `write.id` stays the same, so your server can skip one that it has.
- **Reject only for good.** `PushRejectedException` sets a write aside. Any other error sends it again later, which is right for a lost connection or an expired token.
- **Turn on `keepsRevisions`** if your server counts the writes of each record. Every write then has a `rev`, and `PushConflictException` reports that another device was first.

## Use several servers

A server can sync some of the collections. One without a list syncs all the others:

```kotlin
val servers = listOf(
    RestAdapter("https://api.example.com"),
    DurableObject("https://my-app.example.com/api/sync", collections = listOf(members)) { signedInUser.idToken() },
)
```

In your own adapter, override `collections`. A collection that no server syncs stays on the device.
