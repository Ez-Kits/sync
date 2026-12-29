package org.ezkits.sync

import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.serializer
import org.ezkits.sync.ffi.CollectionConfig
import org.ezkits.sync.ffi.Engine
import org.ezkits.sync.ffi.EngineConfig
import org.ezkits.sync.ffi.EngineEvent
import org.ezkits.sync.ffi.EventListener
import org.ezkits.sync.ffi.Write
import org.ezkits.sync.ffi.openEngine
import org.ezkits.sync.ffi.Conflict as FfiConflict
import org.ezkits.sync.ffi.ConflictResolver as FfiResolver
import org.ezkits.sync.ffi.Resolution as FfiResolution

/**
 * Decides what happens when the server changed a record that also has local writes. It runs while
 * the database is locked: return quickly, and do not use the client in it.
 */
public fun interface ConflictResolver {
    /** Decides one conflict. If it throws, the server's changes are tried again later. */
    public fun resolve(conflict: Conflict): Resolution
}

/**
 * A database of synced collections. Writes are saved on the device right away and sent to the
 * server when it can be reached, also after the app was closed in between.
 *
 * Open one client per database file and keep it as long as the app runs.
 */
public class SyncClient private constructor(
    private val engine: Engine,
    private val state: State,
) {
    /** What the client does and sees from now on. A slow collector misses the oldest events. */
    public val events: SharedFlow<SyncEvent> = state.events.asSharedFlow()

    /** How many writes the server has not taken yet, also those it refused. */
    public val pendingWrites: Flow<Long> = state.outbox
        .map { fromEngine { engine.pendingCount() }.toLong() }
        .distinctUntilChanged()

    /** Start syncing, or go on after [pause]. */
    public fun start(): Unit = engine.start()

    /** Stop syncing. The app can still read and write; the writes are sent after the next [start]. */
    public fun pause(): Unit = engine.pause()

    /** The rows of one of the client's collections. */
    public fun <T : Any> collection(collection: SyncCollection<T>): CollectionClient<T> {
        val changed = state(collection)
        return CollectionClient(this, engine, collection, changed.version, changed.pull.asStateFlow())
    }

    private fun state(collection: SyncCollection<*>) = state.collections[collection.name]
        ?: throw IllegalArgumentException("\"${collection.name}\" is not a collection of this client")

    /**
     * Run a `SELECT` on the tables of the client's database, and read each row as a [T] by the names
     * of its columns. Arguments are strings, numbers, booleans or `null`.
     *
     * ```
     * val open = client.query<Todo>("SELECT * FROM todos WHERE done = ? ORDER BY title", false)
     * ```
     *
     * With a [DatabaseAdapter], read your database with its own library instead.
     */
    public suspend inline fun <reified T : Any> query(sql: String, vararg arguments: Any?): List<T> =
        query(serializer<T>(), sql, arguments.toList())

    /** [query] with the serializer of the rows' type. */
    public suspend fun <T : Any> query(serializer: KSerializer<T>, sql: String, arguments: List<Any?>): List<T> {
        val rows = fromEngine { engine.query(sql, arguments(arguments)) }
        return rowJson.decodeFromString(ListSerializer(JsonObject.serializer()), rows)
            .map { rowJson.decodeFromJsonElement(serializer, serializer.descriptor.fromColumns(it)) }
    }

    /**
     * The result of [query] now, and again after each change to one of the [collections], from this
     * app or from the server. List every collection that the query reads; none means all of them. A
     * result equal to the one before is left out.
     *
     * ```
     * client.liveQuery(todos) { query<Todo>("SELECT * FROM todos WHERE done = ?", false) }
     * ```
     *
     * It ends with an error if [query] throws.
     */
    public fun <T> liveQuery(vararg collections: SyncCollection<*>, query: suspend SyncClient.() -> T): Flow<T> {
        val changed = if (collections.isEmpty()) state.collections.values else collections.map(::state)
        return combine(changed.map { it.version }) { it.sum() }
            .conflate()
            .map { query() }
            .distinctUntilChanged()
    }

    /**
     * Save several writes at once: all of them, or none if one fails.
     *
     * ```
     * client.write {
     *     insert(lists, list)
     *     delete(todos, oldTodo)
     * }
     * ```
     */
    public suspend fun write(writes: WriteScope.() -> Unit): Unit =
        fromEngine { engine.write(WriteScope().apply(writes).writes) }

    /** The ids of the writes the server refused since the client was opened. */
    public suspend fun rejectedWrites(): List<String> = fromEngine { engine.rejectedIds() }

    /** Send the refused writes again now, such as after the user signed in. */
    public fun retryRejected(): Unit = engine.retryRejected()

    /** Drop a refused write, so that it is not sent again. The local row keeps its value. */
    public suspend fun discard(writeId: String): Unit = fromEngine { engine.discard(writeId) }

    /** Try to send waiting writes now, such as when the network is back. */
    public fun pushNow(): Unit = engine.pushNow()

    /** Stop syncing and close the database. The client cannot be used after this. */
    public suspend fun close(): Unit = engine.shutdown()

    public companion object {
        /**
         * Open a client. It does not sync until [start].
         *
         * @param path The database file; `null` keeps the data in memory, for tests.
         * @param collections The client's collections.
         * @param servers Where to sync. A collection that none of them syncs stays on the device.
         * @param migrations SQL that creates and changes your tables. Each runs once per database, in
         *   this order. Add new ones at the end, and never change one that users already ran.
         * @param resolver Decides conflicts. Without one, local writes win.
         */
        public suspend fun open(
            path: String?,
            collections: List<SyncCollection<*>>,
            servers: List<SyncServer> = emptyList(),
            migrations: List<String> = emptyList(),
            resolver: ConflictResolver? = null,
        ): SyncClient = open(path, migrations, null, collections, servers, resolver)

        /**
         * Open a client that keeps its data in your app's own database. It does not sync until
         * [start].
         *
         * @param database Your database. Its tables have to be there already.
         * @param collections The client's collections, each with its `table`.
         * @param servers Where to sync. A collection that none of them syncs stays on the device.
         * @param resolver Decides conflicts. Without one, local writes win.
         */
        public suspend fun open(
            database: DatabaseAdapter,
            collections: List<SyncCollection<*>>,
            servers: List<SyncServer> = emptyList(),
            resolver: ConflictResolver? = null,
        ): SyncClient = open(null, emptyList(), database, collections, servers, resolver)

        private suspend fun open(
            path: String?,
            migrations: List<String>,
            database: DatabaseAdapter?,
            collections: List<SyncCollection<*>>,
            servers: List<SyncServer>,
            resolver: ConflictResolver?,
        ): SyncClient {
            val state = State(collections.map { it.name })
            val config = EngineConfig(
                path,
                collections.map { CollectionConfig(it.name, it.key, it.table?.let(it.serializer.descriptor::table)) },
                migrations,
            )
            val engine = fromEngine {
                openEngine(
                    config,
                    state,
                    resolver?.let(::EngineResolver),
                    servers.map(SyncServer::toEngine),
                    database?.let(::EngineDatabase),
                )
            }
            // Later states arrive as events, none before `start`.
            for ((name, collection) in state.collections) {
                fromEngine { engine.pullState(name) }?.let { collection.pull.value = it.toPublic() }
            }
            return SyncClient(engine, state)
        }
    }

    internal class CollectionState {
        /** Grows with every change to the collection. */
        val version = MutableStateFlow(0L)
        val pull = MutableStateFlow(PullState())
    }

    private class State(names: List<String>) : EventListener {
        val collections = names.associateWith { CollectionState() }

        /** Grows with every change to the outbox. */
        val outbox = MutableStateFlow(0L)
        val events = MutableSharedFlow<SyncEvent>(
            extraBufferCapacity = 256,
            onBufferOverflow = BufferOverflow.DROP_OLDEST,
        )

        override fun onEvent(event: EngineEvent) {
            when (event) {
                is EngineEvent.LocalChanges -> {
                    changed(event.changes.map { it.collection })
                    outbox.grow()
                }
                is EngineEvent.RemoteChanges -> changed(event.changes.map { it.collection })
                is EngineEvent.PullProgress -> collections[event.collection]?.pull?.value = event.state.toPublic()
                is EngineEvent.OutboxChanged, is EngineEvent.WriteRejected -> outbox.grow()
                is EngineEvent.Missed -> {
                    changed(collections.keys)
                    outbox.grow()
                }
                is EngineEvent.Synced, is EngineEvent.Failed -> {}
            }
            event.toPublic()?.let(events::tryEmit)
        }

        private fun changed(names: Collection<String>) =
            names.toSet().forEach { collections[it]?.version?.grow() }

        private fun MutableStateFlow<Long>.grow() = update { it + 1 }
    }
}

/** Collects the writes of [SyncClient.write]. */
public class WriteScope internal constructor() {
    internal val writes = mutableListOf<Write>()

    /** Insert a new row. */
    public fun <T : Any> insert(collection: SyncCollection<T>, row: T) {
        writes += Write.Insert(collection.name, collection.encode(row))
    }

    /** Save a new value of a row. */
    public fun <T : Any> update(collection: SyncCollection<T>, row: T) {
        writes += Write.Update(collection.name, collection.encode(row))
    }

    /** Delete a row. */
    public fun <T : Any> delete(collection: SyncCollection<T>, row: T) {
        writes += Write.DeleteRow(collection.name, collection.encode(row))
    }
}

private class EngineResolver(private val resolver: ConflictResolver) : FfiResolver {
    override fun resolve(conflict: FfiConflict): FfiResolution {
        val resolution = try {
            resolver.resolve(Conflict(conflict.remote.toPublic(), conflict.local?.let(::parseRow)))
        } catch (error: Exception) {
            throw error.toEngine()
        }
        return when (resolution) {
            Resolution.Local -> FfiResolution.Local
            Resolution.Remote -> FfiResolution.Remote
            is Resolution.Merge -> FfiResolution.Merge(resolution.row)
        }
    }
}
