package org.ezkits.sync

import kotlinx.serialization.json.JsonObject
import org.ezkits.sync.ffi.Change as FfiChange
import org.ezkits.sync.ffi.ChangeKind as FfiChangeKind
import org.ezkits.sync.ffi.EngineEvent
import org.ezkits.sync.ffi.PullState as FfiPullState
import org.ezkits.sync.ffi.SyncException as FfiException

/** Something the client could not do. */
public class SyncException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** What a change does to its record. */
public enum class ChangeKind { CREATE, UPDATE, DELETE }

/**
 * A change to one record, local or from the server.
 *
 * @property recordId The key as text, or a JSON array of a composite key's values.
 * @property data The row's fields; `null` for a deleted record.
 */
public data class Change(
    val collection: String,
    val recordId: String,
    val kind: ChangeKind,
    val data: JsonObject?,
) {
    /** The row as the type of [collection]; `null` for a deleted record. */
    public fun <T : Any> row(collection: SyncCollection<T>): T? = data?.let(collection::decode)
}

/**
 * How far a collection's download is.
 *
 * @property available There is something to show: the data was downloaded before, or just now.
 * @property hasRemoteData Whether the server has data for the collection; `null` until known.
 * @property caughtUp The server's current data is here.
 * @property pulled How many changes this download brought.
 * @property total How many it will bring, when the server counted them.
 * @property lastPulledAt When a download last brought something, in milliseconds since 1970.
 */
public data class PullState(
    val available: Boolean = false,
    val hasRemoteData: Boolean? = null,
    val caughtUp: Boolean = false,
    val pulled: Long = 0,
    val total: Long? = null,
    val lastPulledAt: Long? = null,
)

/** Something the client did or saw. */
public sealed interface SyncEvent {
    /** Writes of this app were saved. */
    public data class LocalChanges(val changes: List<Change>) : SyncEvent

    /** Changes from the server were saved. */
    public data class RemoteChanges(val changes: List<Change>) : SyncEvent

    /** The server took writes, or sent changes. */
    public data object Synced : SyncEvent

    /** Syncing failed. The client tries again by itself. */
    public data class Failed(val reason: String) : SyncEvent

    /** The server refused a write for good. See [SyncClient.discard] and [SyncClient.retryRejected]. */
    public data class WriteRejected(val writeId: String, val collection: String, val reason: String) : SyncEvent
}

/** A server change to a record that has local writes the server has not taken yet. */
public class Conflict internal constructor(
    /** The server's change. */
    public val remote: Change,
    /** The local row; `null` if the record was deleted here. */
    public val local: JsonObject?,
) {
    /** The collection's name. */
    public val collection: String get() = remote.collection

    /** The server's row; `null` if the record was deleted there. */
    public fun <T : Any> remote(collection: SyncCollection<T>): T? = remote.row(collection)

    /** The local row; `null` if the record was deleted here. */
    public fun <T : Any> local(collection: SyncCollection<T>): T? = local?.let(collection::decode)
}

/** What to do about a [Conflict]. */
public sealed interface Resolution {
    /** Keep the local writes, and send them. */
    public data object Local : Resolution

    /** Take the server's change, and drop the local writes. */
    public data object Remote : Resolution

    /** Save and send this row. Make one with [merge]. */
    public class Merge internal constructor(internal val row: String) : Resolution

    public companion object {
        /** Save and send [row] instead of either side. */
        public fun <T : Any> merge(collection: SyncCollection<T>, row: T): Resolution = Merge(collection.encode(row))
    }
}

internal fun parseRow(row: String): JsonObject = rowJson.decodeFromString(JsonObject.serializer(), row)

internal fun FfiChangeKind.toPublic(): ChangeKind = when (this) {
    FfiChangeKind.CREATE -> ChangeKind.CREATE
    FfiChangeKind.UPDATE -> ChangeKind.UPDATE
    FfiChangeKind.DELETE -> ChangeKind.DELETE
}

internal fun FfiChange.toPublic(): Change = Change(
    collection = collection,
    recordId = recordId,
    kind = kind.toPublic(),
    data = row?.let(::parseRow),
)

internal fun FfiPullState.toPublic(): PullState = PullState(
    available = available,
    hasRemoteData = hasRemoteData,
    caughtUp = caughtUp,
    pulled = pulled.toLong(),
    total = total?.toLong(),
    lastPulledAt = lastPulledAt?.toLong(),
)

/** The event for the app; `null` for one the client only uses itself. */
internal fun EngineEvent.toPublic(): SyncEvent? = when (this) {
    is EngineEvent.LocalChanges -> SyncEvent.LocalChanges(changes.map(FfiChange::toPublic))
    is EngineEvent.RemoteChanges -> SyncEvent.RemoteChanges(changes.map(FfiChange::toPublic))
    is EngineEvent.Synced -> SyncEvent.Synced
    is EngineEvent.Failed -> SyncEvent.Failed(reason)
    is EngineEvent.WriteRejected -> SyncEvent.WriteRejected(writeId, collection, reason)
    is EngineEvent.OutboxChanged, is EngineEvent.PullProgress, is EngineEvent.Missed -> null
}

/** Runs a call of the engine or of the app's code for it, with errors of the other side's type. */
internal inline fun <T> fromEngine(call: () -> T): T = try {
    call()
} catch (error: FfiException.Failed) {
    throw SyncException(error.reason, error)
}

internal fun Throwable.toEngine(): FfiException = FfiException.Failed(message ?: toString())
