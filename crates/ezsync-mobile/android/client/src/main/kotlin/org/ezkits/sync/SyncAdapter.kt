package org.ezkits.sync

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.ezkits.sync.ffi.Checkpoint
import org.ezkits.sync.ffi.PushFailure
import org.ezkits.sync.ffi.Server
import org.ezkits.sync.ffi.ServerChange
import org.ezkits.sync.ffi.TokenProvider
import org.ezkits.sync.ffi.PendingWrite as FfiPendingWrite
import org.ezkits.sync.ffi.PullStream as FfiPullStream
import org.ezkits.sync.ffi.PushBatch as FfiPushBatch
import org.ezkits.sync.ffi.SyncAdapter as FfiAdapter

/** Where a client syncs: a [DurableObject], or your own server through a [SyncAdapter]. */
public sealed interface SyncServer {
    /** The collections it syncs; `null` for every one that no other server of the client lists. */
    public val collections: List<SyncCollection<*>>?
}

/**
 * The Durable Object to sync with (`@ez-kits/sync-durable-object/server`).
 *
 * @property url The URL of your sync route, such as `https://app.example.com/api/sync`.
 * @property token Gets a token that your server checks. It runs on every connect, and when the
 *   server wants a new token. If it throws, the client tries again later.
 */
public class DurableObject(
    public val url: String,
    override val collections: List<SyncCollection<*>>? = null,
    public val token: suspend () -> String,
) : SyncServer

/**
 * Syncs with a server of your own. The client calls it while it syncs, and keeps the order, the
 * retries and the conflicts for you.
 */
public interface SyncAdapter : SyncServer {
    override val collections: List<SyncCollection<*>>? get() = null

    /**
     * Whether your server keeps a revision of each record, one higher with every write, and refuses
     * a write whose [PendingWrite.rev] is not the next one. Conflicts are then found exactly.
     */
    public val keepsRevisions: Boolean get() = false

    /**
     * Bring the server's changes to the device with [PullStream.commit], for as long as there may
     * be more. It is cancelled when the client pauses, so stop your listeners in a `finally`.
     *
     * Returning means that everything was delivered, and nothing more comes until the client
     * starts again. If it throws, it runs again later, from the last saved checkpoints.
     */
    public suspend fun pull(stream: PullStream)

    /**
     * Send the writes to your server, in their order. Returning means that the server saved all of
     * them.
     *
     * Throw [PushRejectedException] when the server will never take a write, and
     * [PushConflictException] when another device changed a record first. After any other
     * exception the writes are sent again later, so your server may get one twice.
     */
    public suspend fun push(batch: PushBatch)
}

/** The server refused writes for good. The client finds out which, and sets those aside. */
public class PushRejectedException(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * Another device changed records first, on a server that keeps revisions.
 *
 * @property records What the server has now, each with its `rev`.
 */
public class PushConflictException(public val records: List<RemoteChange>) :
    Exception("Another device changed the records first")

/** A row or a deletion from your server. Make one with [save] or [delete]. */
public class RemoteChange private constructor(internal val change: ServerChange) {
    public companion object {
        /** The record has this value now. Give [rev] if the server keeps revisions. */
        public fun <T : Any> save(collection: SyncCollection<T>, row: T, rev: Long? = null): RemoteChange =
            RemoteChange(ServerChange.Save(collection.name, collection.encode(row), rev?.toULong()))

        /** The record has these fields now, with the key's. Fields left out keep their value. */
        public fun save(collection: String, fields: JsonObject, rev: Long? = null): RemoteChange =
            RemoteChange(ServerChange.Save(collection, fields.toString(), rev?.toULong()))

        /** The record with this key is gone. */
        public fun delete(collection: String, key: String, rev: Long? = null): RemoteChange =
            delete(collection, JsonPrimitive(key), rev)

        /** The record with this key is gone. */
        public fun delete(collection: String, key: Long, rev: Long? = null): RemoteChange =
            delete(collection, JsonPrimitive(key), rev)

        /** The record with this key is gone. A composite key is an object of its fields. */
        public fun delete(collection: String, key: JsonElement, rev: Long? = null): RemoteChange =
            RemoteChange(ServerChange.Delete(collection, key.toString(), rev?.toULong()))
    }
}

/** Where [SyncAdapter.pull] delivers. Use it from any thread. */
public class PullStream internal constructor(private val stream: FfiPullStream) {
    /** The names of the collections to pull. */
    public val collections: List<String> = stream.collections()

    /**
     * Where the last pull stopped, by collection name, as you gave it to [commit]. A collection
     * that was never pulled has none: bring everything.
     */
    public val checkpoints: Map<String, String> = stream.checkpoints().associate { it.collection to it.value }

    /**
     * Save changes, and with them how far the pull came: both, or neither.
     *
     * @param checkpoints Any text that tells your server where to go on, by collection name.
     */
    public fun commit(changes: List<RemoteChange>, checkpoints: Map<String, String> = emptyMap()): Unit =
        fromEngine { stream.commit(changes.map { it.change }, checkpoints.map { Checkpoint(it.key, it.value) }, false) }

    /**
     * Save the first rows of a collection, so that the app has something to show before the whole
     * pull is here. The pull has to bring them again.
     */
    public fun preview(collection: String, changes: List<RemoteChange>) {
        fromEngine { stream.commit(changes.map { it.change }, emptyList(), true) }
        stream.previewed(collection, changes.isNotEmpty())
    }

    /**
     * Everything the server has now was delivered, for these collections or for all. Call it when
     * [SyncAdapter.pull] goes on to wait for more. Returning from it says the same.
     */
    public fun caughtUp(collections: List<String>? = null): Unit = stream.caughtUp(collections)

    /** How many changes this pull of a collection brings, for a progress bar. */
    public fun count(collection: String, total: Long): Unit = stream.count(collection, total.toULong())

    /** End the pull, to be started again later. For a listener's callback, which cannot throw. */
    public fun fail(error: Throwable): Unit = stream.fail(error.message ?: error.toString())
}

/** Writes for your server, in the order they were made. */
public class PushBatch internal constructor(private val batch: FfiPushBatch) {
    /** The id of this device's database: the same on every push. */
    public val clientId: String = batch.clientId()

    /** The writes. */
    public val writes: List<PendingWrite> = batch.writes().map(::PendingWrite)

    /**
     * The server saved these writes. Only needed when you send a batch in parts: if a later part
     * fails, these are not sent again.
     */
    public suspend fun accept(writes: List<PendingWrite>): Unit = fromEngine { batch.accept(writes.map { it.id }) }
}

/** A write for your server. */
public class PendingWrite internal constructor(write: FfiPendingWrite) {
    /** Its id, the same each time it is sent. A server can use it to skip one it already saved. */
    public val id: String = write.id

    /** The collection's name. */
    public val collection: String = write.collection

    /** What it does. */
    public val kind: ChangeKind = write.kind.toPublic()

    /** The key as text, or a JSON array of a composite key's values. */
    public val recordId: String = write.recordId

    /** The key: a value, or an object of a composite key's fields. */
    public val key: JsonElement = rowJson.parseToJsonElement(write.key)

    /** The fields to write; `null` for a delete. An update may have only some fields. */
    public val data: JsonObject? = write.row?.let(::parseRow)

    /** The record's next revision, if the server keeps them ([SyncAdapter.keepsRevisions]). */
    public val rev: Long? = write.rev?.toLong()
}

internal fun SyncServer.toEngine(): Server {
    val names = collections?.map { it.name }
    return when (this) {
        is DurableObject -> Server.DurableObject(names, url, EngineTokens(this))
        is SyncAdapter -> Server.Custom(names, keepsRevisions, EngineAdapter(this))
    }
}

private class EngineTokens(private val server: DurableObject) : TokenProvider {
    override suspend fun token(): String = toEngine { server.token() }
}

private class EngineAdapter(private val adapter: SyncAdapter) : FfiAdapter {
    override suspend fun pull(stream: FfiPullStream): Unit = toEngine { adapter.pull(PullStream(stream)) }

    override suspend fun push(batch: FfiPushBatch): Unit = try {
        adapter.push(PushBatch(batch))
    } catch (error: CancellationException) {
        throw error
    } catch (error: PushRejectedException) {
        throw PushFailure.Rejected(error.message ?: error.toString())
    } catch (error: PushConflictException) {
        throw PushFailure.Conflict(error.records.map { it.change })
    } catch (error: Exception) {
        throw PushFailure.Failed(error.message ?: error.toString())
    }
}

/** Runs the app's code for the engine, with errors of the engine's type. */
internal suspend fun <T> toEngine(call: suspend () -> T): T = try {
    call()
} catch (error: CancellationException) {
    throw error
} catch (error: Exception) {
    throw error.toEngine()
}
