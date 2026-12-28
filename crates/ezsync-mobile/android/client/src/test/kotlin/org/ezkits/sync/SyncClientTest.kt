package org.ezkits.sync

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.flow.transformWhile
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull

@Serializable
data class Todo(val id: String, val title: String, val done: Boolean = false, val note: String? = null)

@Serializable
data class Member(val group: String, val user: Long, val role: String)

val todos = syncCollection<Todo>("todos")
val members = syncCollection<Member>("members", "group", "user")

fun test(body: suspend CoroutineScope.() -> Unit) = runBlocking { withTimeout(60_000, body) }

class SyncClientTest {
    private suspend fun local(path: String? = null) = SyncClient.open(path, listOf(todos, members))

    @Test
    fun `reads and writes typed rows`() = test {
        val client = local()
        val rows = client.collection(todos)
        rows.insert(Todo("b", "second", note = "keep"))
        rows.insert(Todo("a", "first"))
        assertEquals(listOf(Todo("a", "first"), Todo("b", "second", note = "keep")), rows.all())

        // A field set back to its default or to null is saved too.
        rows.update(Todo("b", "second", done = true))
        rows.update(Todo("b", "second"))
        assertEquals(Todo("b", "second"), rows.get("b"))

        rows.updateFields(buildJsonObject { put("id", "a"); put("done", true) })
        assertEquals(Todo("a", "first", done = true), rows.get("a"))
        rows.delete(Todo("a", ""))
        rows.deleteByKey("b")
        rows.deleteByKey("missing")
        assertEquals(emptyList(), rows.all())
        client.close()
    }

    @Test
    fun `composite and number keys`() = test {
        val numbers = syncCollection<Counter>("counters")
        val client = SyncClient.open(null, listOf(members, numbers))
        val rows = client.collection(members)
        val key = buildJsonObject { put("group", "g"); put("user", 7) }
        rows.insert(Member("g", 7, "owner"))
        assertEquals("owner", rows.get(key)?.role)
        rows.deleteByKey(key)
        assertNull(rows.get(key))
        rows.insert(Member("g", 7, "owner"))
        rows.delete(Member("g", 7, "any"))
        assertEquals(emptyList(), rows.all())

        client.collection(numbers).insert(Counter(5, 1.5))
        assertEquals(Counter(5, 1.5), client.collection(numbers).get(5))
        assertEquals(Counter(5, 1.5), client.collection(numbers).observe(5).first())
        client.collection(numbers).deleteByKey(5)
        assertNull(client.collection(numbers).get(5))
        client.close()
    }

    @Serializable
    data class Counter(val id: Long, val value: Double)

    @Test
    fun `a transaction saves everything or nothing`() = test {
        val client = local()
        client.write {
            insert(todos, Todo("a", "one"))
            insert(members, Member("g", 1, "owner"))
            update(todos, Todo("a", "two"))
        }
        assertEquals(3, client.pendingWrites.first())
        val unknown = syncCollection<Todo>("unknown")
        val error = assertFailsWith<SyncException> {
            client.write {
                delete(todos, Todo("a", ""))
                insert(unknown, Todo("a", ""))
            }
        }
        assertContains(error.message!!, "\"unknown\" is not a collection")
        assertEquals(listOf(Todo("a", "two")), client.collection(todos).all())
        assertFailsWith<IllegalArgumentException> { client.collection(unknown) }
        client.close()
    }

    @Test
    fun `observes rows, events and waiting writes`() = test {
        val client = local()
        val rows = client.collection(todos)
        val lists = async {
            rows.observe().transformWhile { emit(it); it.size < 2 }.toList()
        }
        val one = async { rows.observe("a").first { it?.done == true } }
        val event = async { client.events.first { it is SyncEvent.LocalChanges } as SyncEvent.LocalChanges }
        val waiting = async { client.pendingWrites.first { it == 3L } }
        kotlinx.coroutines.yield()
        rows.insert(Todo("a", "one"))
        rows.insert(Todo("b", "two"))
        rows.update(Todo("a", "one", done = true))
        assertEquals(listOf("a", "b"), lists.await().last().map { it.id })
        assertEquals(Todo("a", "one", done = true), one.await())
        val change = event.await().changes.single()
        assertEquals("a", change.recordId)
        assertEquals(ChangeKind.CREATE, change.kind)
        assertEquals(Todo("a", "one"), change.row(todos))
        assertEquals(JsonNull, change.data!!["note"])
        assertEquals(JsonPrimitive(false), change.data["done"])
        assertEquals(3, waiting.await())
        assertFalse(rows.pullState.value.available)
        client.close()
    }

    @Test
    fun `one client per file, which keeps the data`() = test {
        val path = Files.createTempDirectory("ezsync").resolve("app.db").toString()
        val client = local(path)
        client.collection(todos).insert(Todo("a", "kept"))
        assertContains(assertFailsWith<SyncException> { local(path) }.message!!, "already open")
        client.close()
        client.start() // ignored once closed
        assertFailsWith<SyncException> { client.collection(todos).all() }
        val again = local(path)
        assertEquals(listOf(Todo("a", "kept")), again.collection(todos).all())
        assertEquals(1, again.pendingWrites.first())
        again.close()
        assertFailsWith<SyncException> { local("/no/such/folder/app.db") }
    }
}
