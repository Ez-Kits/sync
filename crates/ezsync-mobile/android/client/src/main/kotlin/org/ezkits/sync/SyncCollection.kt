package org.ezkits.sync

import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.serializer

/** Every field is written, also one at its default: a missing field would keep its old value. */
internal val rowJson = Json {
    encodeDefaults = true
    ignoreUnknownKeys = true
}

/**
 * A synced collection and the type of its rows. Make one with [syncCollection].
 *
 * @property name The collection's name, as the server knows it.
 * @property key The fields of the primary key: one, or several for a composite key.
 * @property table The table that holds its rows, with a column for each field to keep, named like
 *   the field. [SyncClient.query] can read it. Without a table, rows are kept as JSON.
 */
public class SyncCollection<T : Any>(
    public val name: String,
    internal val serializer: KSerializer<T>,
    public val key: List<String> = listOf("id"),
    public val table: String? = null,
) {
    internal fun encode(row: T): String = rowJson.encodeToString(serializer, row)

    internal fun decode(row: JsonObject): T = rowJson.decodeFromJsonElement(serializer, row)
}

/**
 * A synced collection of a `@Serializable` type.
 *
 * ```
 * val todos = syncCollection<Todo>("todos")
 * val members = syncCollection<Member>("members", "groupId", "userId") // a composite key
 * val notes = syncCollection<Note>("notes", table = "notes") // in a table of its own
 * ```
 */
public inline fun <reified T : Any> syncCollection(name: String, vararg key: String, table: String? = null): SyncCollection<T> =
    SyncCollection(name, serializer<T>(), key.toList().ifEmpty { listOf("id") }, table)
