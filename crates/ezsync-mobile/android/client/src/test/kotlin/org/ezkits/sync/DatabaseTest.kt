package org.ezkits.sync

import app.cash.sqldelight.TransacterImpl
import app.cash.sqldelight.db.QueryResult
import app.cash.sqldelight.db.SqlCursor
import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.db.SqlPreparedStatement
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.flow.transformWhile
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

@Serializable
data class Task(
    val id: String,
    val listId: String,
    val title: String,
    val done: Boolean = false,
    val tags: List<String> = emptyList(),
    val hours: Double? = null,
)

@Serializable
data class TaskList(val id: String, val name: String)

@Serializable
data class OpenTasks(val name: String, val open: Long, val hasOpen: Boolean)

val tasks = syncCollection<Task>("tasks", table = "tasks")
val lists = syncCollection<TaskList>("lists", table = "lists")

/** `done` and `tags` have plain types, as Room makes them. */
private val tables = listOf(
    "CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
    """
    CREATE TABLE tasks (
        id TEXT PRIMARY KEY, listId TEXT NOT NULL, title TEXT NOT NULL,
        done INTEGER NOT NULL, tags TEXT NOT NULL, hours REAL
    )
    """,
)

class DatabaseTest {
    private suspend fun local() = SyncClient.open(null, listOf(tasks, lists), migrations = tables)

    @Test
    fun `queries tables`() = test {
        val client = local()
        val milk = Task("1", "home", "Milk", tags = listOf("shop"), hours = 2.0)
        val bread = Task("2", "home", "Bread", done = true)
        client.write {
            insert(lists, TaskList("home", "Home"))
            insert(tasks, milk)
            insert(tasks, bread)
        }
        assertEquals(listOf(milk, bread), client.collection(tasks).all())
        assertEquals(listOf(milk), client.query<Task>("SELECT * FROM tasks WHERE done = ?", false))
        assertEquals(listOf(milk), client.query<Task>("SELECT * FROM tasks WHERE hours > ? AND title = ?", 1.5, "Milk"))
        val counts = client.query<OpenTasks>(
            """
            SELECT lists.name, count(*) AS open, count(*) > 0 AS hasOpen
            FROM lists JOIN tasks ON tasks.listId = lists.id WHERE NOT tasks.done GROUP BY lists.id
            """,
        )
        assertEquals(listOf(OpenTasks("Home", 1, true)), counts)

        client.collection(tasks).updateFields(buildJsonObject { put("id", "1"); put("done", true) })
        assertEquals(milk.copy(done = true), client.collection(tasks).get("1"))

        val error = assertFailsWith<SyncException> { client.query<Task>("DELETE FROM tasks") }
        assertContains(error.message!!, "can only read")
        assertFailsWith<IllegalArgumentException> { client.query<Task>("SELECT ?", client) }
        val untyped = client.query<JsonObject>("SELECT count(*) AS n, NULL AS none FROM tasks")
        assertEquals(listOf(buildJsonObject { put("n", 2); put("none", JsonNull) }), untyped)
        client.close()
    }

    @Test
    fun `live queries run again after a change`() = test {
        val client = local()
        val open = client.liveQuery(tasks) { query<Task>("SELECT * FROM tasks WHERE NOT done ORDER BY title") }
        val seen = async {
            open.transformWhile { rows -> emit(rows.map { it.title }); rows.size < 2 }.toList()
        }
        open.first()
        // Neither changes the result: another collection, and a row that the query leaves out.
        client.collection(lists).insert(TaskList("home", "Home"))
        client.collection(tasks).insert(Task("0", "home", "Done", done = true))
        client.collection(tasks).insert(Task("1", "home", "Milk"))
        open.first { it.size == 1 }
        client.collection(tasks).insert(Task("2", "home", "Bread"))
        val results = seen.await()
        assertEquals(results.distinct(), results)
        assertEquals(listOf("Bread", "Milk"), results.last())

        // Every collection, and a query that is not SQL.
        assertEquals(1, client.liveQuery { collection(lists).all().size }.first())
        assertFailsWith<SyncException> { client.liveQuery(tasks) { query<Task>("SELECT") }.first() }
        assertFailsWith<IllegalArgumentException> { client.liveQuery(todos) { 1 } }
        client.close()
    }

    @Test
    fun `keeps its data in the app's database`() = test {
        val driver = JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY)
        tables.forEach { driver.execute(null, it, 0) }
        val client = SyncClient.open(DelightAdapter(driver), listOf(tasks, lists))
        val milk = Task("1", "home", "Milk", tags = listOf("shop"), hours = 1.5)
        client.collection(tasks).insert(milk)
        assertEquals(milk, client.collection(tasks).get("1"))
        assertEquals(1, client.pendingWrites.first())

        val titles = client.liveQuery(tasks) { driver.titles() }
        val later = async { titles.first { it.size == 2 } }
        client.collection(tasks).insert(Task("2", "home", "Bread"))
        assertEquals(listOf("Bread", "Milk"), later.await())

        // One write fails: nothing of the transaction stays.
        driver.execute(null, "CREATE UNIQUE INDEX one_title ON tasks (title)", 0)
        val error = assertFailsWith<SyncException> {
            client.write {
                insert(tasks, Task("3", "home", "Eggs"))
                insert(tasks, Task("4", "home", "Milk"))
            }
        }
        assertContains(error.message!!, "UNIQUE")
        assertEquals(listOf("Bread", "Milk"), driver.titles())
        assertFailsWith<SyncException> { client.query<Task>("SELECT * FROM tasks") }
        client.close()
    }

    private fun SqlDriver.titles(): List<String> = DelightTransaction(this).select("SELECT title FROM tasks ORDER BY title")
        .map { it.single() as String }
}

/** SQLDelight: its transactions are blocks that cannot suspend, on one thread. */
private class DelightAdapter(private val driver: SqlDriver) : DatabaseAdapter {
    private val transacter = object : TransacterImpl(driver) {}

    override suspend fun transaction(work: suspend (DatabaseTransaction) -> Unit) {
        transacter.transaction { runBlocking { work(DelightTransaction(driver)) } }
        driver.notifyListeners("tasks", "lists")
    }
}

private class DelightTransaction(private val driver: SqlDriver) : DatabaseTransaction {
    override suspend fun execute(sql: String, arguments: List<Any?>) {
        driver.execute(null, sql, arguments.size) { bind(arguments) }
    }

    override suspend fun query(sql: String, arguments: List<Any?>): List<List<Any?>> = select(sql, arguments)

    fun select(sql: String, arguments: List<Any?> = emptyList()): List<List<Any?>> =
        driver.executeQuery(null, sql, ::rows, arguments.size) { bind(arguments) }.value

    private fun rows(cursor: SqlCursor): QueryResult<List<List<Any?>>> {
        val results = (cursor as app.cash.sqldelight.driver.jdbc.JdbcCursor).resultSet
        val rows = mutableListOf<List<Any?>>()
        while (cursor.next().value) rows += (1..results.metaData.columnCount).map(results::getObject)
        return QueryResult.Value(rows)
    }

    private fun SqlPreparedStatement.bind(arguments: List<Any?>) = arguments.forEachIndexed { index, value ->
        when (value) {
            null -> bindString(index, null)
            is Long -> bindLong(index, value)
            is Double -> bindDouble(index, value)
            else -> bindString(index, value as String)
        }
    }
}
