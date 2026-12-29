package org.ezkits.sync

import android.content.Context
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.withContext

/**
 * Open a client on a database file of the app.
 *
 * @param name The file's name, such as `todos.db`, among the app's databases.
 * @param collections The client's collections.
 * @param servers Where to sync. A collection that none of them syncs stays on the device.
 * @param migrations SQL that creates and changes your tables. Each runs once per database, in this
 *   order. Add new ones at the end, and never change one that users already ran.
 * @param resolver Decides conflicts. Without one, local writes win.
 */
public suspend fun SyncClient.Companion.open(
    context: Context,
    name: String,
    collections: List<SyncCollection<*>>,
    servers: List<SyncServer> = emptyList(),
    migrations: List<String> = emptyList(),
    resolver: ConflictResolver? = null,
): SyncClient {
    val file = withContext(Dispatchers.IO) {
        context.getDatabasePath(name).also { it.parentFile?.mkdirs() }
    }
    return open(file.path, collections, servers, migrations, resolver)
}

/**
 * Sync while the app is on screen, and pause while it is in the background. Use this instead of
 * [SyncClient.start] and [SyncClient.pause]. It runs until the calling
 * coroutine is cancelled, so give it a coroutine of its own:
 *
 * ```
 * appScope.launch { client.syncWhileVisible() }
 * ```
 */
public suspend fun SyncClient.syncWhileVisible(): Nothing = withContext(Dispatchers.Main.immediate) {
    val lifecycle = ProcessLifecycleOwner.get().lifecycle
    val observer = object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) = start()

        override fun onStop(owner: LifecycleOwner) = pause()
    }
    // Tells the observer about the current state too.
    lifecycle.addObserver(observer)
    try {
        awaitCancellation()
    } finally {
        lifecycle.removeObserver(observer)
        pause()
    }
}
