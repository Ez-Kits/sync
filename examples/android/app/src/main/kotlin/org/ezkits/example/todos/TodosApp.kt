package org.ezkits.example.todos

import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import org.ezkits.sync.DurableObject
import org.ezkits.sync.SyncClient
import org.ezkits.sync.open
import org.ezkits.sync.syncCollection
import org.ezkits.sync.syncWhileVisible

/** The same fields as `examples/sync-durable-object/src/db/schema.ts`. */
@Serializable
data class Todo(val id: String, val title: String, val completed: Boolean = false, val updatedAt: Long)

val todos = syncCollection<Todo>("todos")

/** `wrangler dev` on this computer, as the emulator reaches it. */
private const val SERVER = "http://10.0.2.2:8787/api/sync"

class TodosApp : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /** One client for as long as the app runs. */
    lateinit var client: Deferred<SyncClient>

    override fun onCreate() {
        super.onCreate()
        client = scope.async {
            // The example server's demo token: `<user>.<expiresAt>`.
            val server = DurableObject(SERVER) { "demo.${System.currentTimeMillis() + 3_600_000}" }
            SyncClient.open(this@TodosApp, "todos.db", listOf(todos), listOf(server))
        }
        scope.launch { client.await().syncWhileVisible() }
    }
}
