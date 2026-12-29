package org.ezkits.sync

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.descriptors.PolymorphicKind
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.StructureKind
import kotlinx.serialization.encoding.CompositeDecoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import org.ezkits.sync.ffi.DatabaseSteps
import org.ezkits.sync.ffi.SqlValue
import org.ezkits.sync.ffi.TableConfig
import org.ezkits.sync.ffi.DatabaseAdapter as FfiAdapter

/**
 * Keeps the client's data in your app's own SQLite database, opened with Room or another library.
 * Synced rows and the client's bookkeeping are written through that library, so its own queries
 * see every change. It needs SQLite 3.24 or newer.
 */
public fun interface DatabaseAdapter {
    /**
     * Run [work] in one transaction that can write. Commit when it returns, and roll back when it
     * throws. The client asks for one transaction at a time.
     *
     * If your library's transaction is a block that cannot suspend, call [work] in it with
     * `runBlocking`.
     */
    public suspend fun transaction(work: suspend (DatabaseTransaction) -> Unit)
}

/**
 * An open transaction of your database. Values are `null`, `Long`, `Double` or `String`, and
 * placeholders in the SQL are `?1`, `?2` and so on.
 */
public interface DatabaseTransaction {
    /** Run a statement that returns no rows. */
    public suspend fun execute(sql: String, arguments: List<Any?>)

    /** Run a query. Each row has its values in the order of the query's columns. */
    public suspend fun query(sql: String, arguments: List<Any?>): List<List<Any?>>
}

internal class EngineDatabase(private val adapter: DatabaseAdapter) : FfiAdapter {
    override suspend fun transaction(steps: DatabaseSteps): Unit = toEngine {
        adapter.transaction { transaction ->
            while (true) {
                val step = steps.next() ?: break
                try {
                    val arguments = step.arguments.map(SqlValue::toPublic)
                    if (step.returnsRows) {
                        steps.answer(transaction.query(step.sql, arguments).map { row -> row.map(::sqlValue) })
                    } else {
                        transaction.execute(step.sql, arguments)
                        steps.answer(emptyList())
                    }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    // The next step is then to roll back.
                    steps.fail(error.message ?: error.toString())
                }
            }
        }
    }
}

private fun SqlValue.toPublic(): Any? = when (this) {
    is SqlValue.Null -> null
    is SqlValue.Integer -> value
    is SqlValue.Real -> value
    is SqlValue.Text -> value
}

private fun sqlValue(value: Any?): SqlValue = when (value) {
    null -> SqlValue.Null
    is String -> SqlValue.Text(value)
    is Boolean -> SqlValue.Integer(if (value) 1 else 0)
    is Double, is Float -> SqlValue.Real((value as Number).toDouble())
    is Number -> SqlValue.Integer(value.toLong())
    else -> throw IllegalArgumentException("A ${value::class.simpleName} is not a Long, Double or String")
}

/** An argument of [SyncClient.query] as JSON. */
internal fun jsonArgument(value: Any?): JsonElement = when (value) {
    null -> JsonNull
    is JsonElement -> value
    is String -> JsonPrimitive(value)
    is Boolean -> JsonPrimitive(value)
    is Number -> JsonPrimitive(value)
    else -> throw IllegalArgumentException("A ${value::class.simpleName} cannot be an argument: pass a string, a number or a boolean")
}

/** What SQLite has no type for. */
private enum class ColumnKind { PLAIN, BOOLEAN, JSON }

@OptIn(ExperimentalSerializationApi::class)
private fun SerialDescriptor.columnKind(): ColumnKind = when {
    isInline -> getElementDescriptor(0).columnKind()
    kind == PrimitiveKind.BOOLEAN -> ColumnKind.BOOLEAN
    kind is StructureKind || kind is PolymorphicKind -> ColumnKind.JSON
    else -> ColumnKind.PLAIN
}

/** The table of a collection whose rows have this shape. */
@OptIn(ExperimentalSerializationApi::class)
internal fun SerialDescriptor.table(name: String): TableConfig {
    // The elements of anything else, such as a JsonObject, are not fields.
    val fields = if (kind == StructureKind.CLASS) elementsCount else 0
    val columns = (0 until fields).groupBy({ getElementDescriptor(it).columnKind() }, ::getElementName)
    return TableConfig(name, columns[ColumnKind.BOOLEAN].orEmpty(), columns[ColumnKind.JSON].orEmpty())
}

/**
 * A row of a query's result, with the `0`, `1` and JSON text of its columns as this shape has them.
 * The engine only knows them from columns declared as `BOOLEAN` or `JSON`.
 */
@OptIn(ExperimentalSerializationApi::class)
internal fun SerialDescriptor.fromColumns(row: JsonObject): JsonObject = JsonObject(
    row.mapValues { (name, value) ->
        // A map or a JsonObject has no fields, and older serialization versions throw when asked for one.
        val index = if (kind == StructureKind.CLASS) getElementIndex(name) else CompositeDecoder.UNKNOWN_NAME
        val column = if (index >= 0) getElementDescriptor(index).columnKind() else ColumnKind.PLAIN
        when {
            value !is JsonPrimitive || value is JsonNull -> value
            column == ColumnKind.BOOLEAN && !value.isString && value.booleanOrNull == null ->
                JsonPrimitive(value.longOrNull != 0L)
            column == ColumnKind.JSON && value.isString -> rowJson.parseToJsonElement(value.content)
            else -> value
        }
    },
)

internal fun arguments(values: List<Any?>): String = JsonArray(values.map(::jsonArgument)).toString()
