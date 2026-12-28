package org.ezkits.sync

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.ezkits.sync.ffi.Engine
import org.ezkits.sync.ffi.Write

/** Reads and writes one collection of a [SyncClient]. */
public class CollectionClient<T : Any> internal constructor(
    private val client: SyncClient,
    private val engine: Engine,
    private val collection: SyncCollection<T>,
    private val version: Flow<Long>,
    /** How far the collection's download is, for a loading screen or a progress bar. */
    public val pullState: StateFlow<PullState>,
) {
    /** Insert a new row. */
    public suspend fun insert(row: T): Unit = client.write { insert(collection, row) }

    /** Save a new value of a row. */
    public suspend fun update(row: T): Unit = client.write { update(collection, row) }

    /** Change some fields of a row. [fields] needs the key's fields too. */
    public suspend fun updateFields(fields: JsonObject): Unit =
        fromEngine { engine.write(listOf(Write.Update(collection.name, fields.toString()))) }

    /** Delete a row. */
    public suspend fun delete(row: T): Unit = client.write { delete(collection, row) }

    /** Delete the row with this key, or do nothing if there is none. */
    public suspend fun deleteByKey(key: String): Unit = deleteByKey(JsonPrimitive(key))

    /** Delete the row with this key, or do nothing if there is none. */
    public suspend fun deleteByKey(key: Long): Unit = deleteByKey(JsonPrimitive(key))

    /** Delete by a composite key: an object of its fields. */
    public suspend fun deleteByKey(key: JsonObject): Unit = deleteByKey(key as JsonElement)

    private suspend fun deleteByKey(key: JsonElement) =
        fromEngine { engine.write(listOf(Write.Delete(collection.name, key.toString()))) }

    /** The row with this key. */
    public suspend fun get(key: String): T? = get(JsonPrimitive(key))

    /** The row with this key. */
    public suspend fun get(key: Long): T? = get(JsonPrimitive(key))

    /** The row with a composite key: an object of its fields. */
    public suspend fun get(key: JsonObject): T? = get(key as JsonElement)

    private suspend fun get(key: JsonElement): T? =
        fromEngine { engine.get(collection.name, key.toString()) }?.let { collection.decode(parseRow(it)) }

    /** Every row, in the order of their keys as text. */
    public suspend fun all(): List<T> =
        rowJson.decodeFromString(ListSerializer(collection.serializer), fromEngine { engine.all(collection.name) })

    /** Every row now, and again after each change, from this app or from the server. */
    public fun observe(): Flow<List<T>> = version.map { all() }.distinctUntilChanged()

    /** The row with this key now, and again after each change; `null` while there is none. */
    public fun observe(key: String): Flow<T?> = version.map { get(key) }.distinctUntilChanged()

    /** The row with this key now, and again after each change; `null` while there is none. */
    public fun observe(key: Long): Flow<T?> = version.map { get(key) }.distinctUntilChanged()
}
