package org.ezkits.sync

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.IOException
import java.util.Collections
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

/** A server in memory that keeps revisions, and refuses the title "bad". */
private class MemoryServer(override val collections: List<SyncCollection<*>>? = null) : SyncAdapter {
    override val keepsRevisions = true
    val rows = Collections.synchronizedMap(sortedMapOf<String, Pair<Todo?, Long>>())
    val pulls = Collections.synchronizedList(mutableListOf<Map<String, String>>())
    val cancelled = CompletableDeferred<Unit>()
    var live: PullStream? = null

    fun change(id: String): RemoteChange {
        val (todo, rev) = rows.getValue(id)
        return if (todo == null) RemoteChange.delete("todos", id, rev) else RemoteChange.save(todos, todo, rev)
    }

    override suspend fun pull(stream: PullStream) {
        pulls += stream.checkpoints
        val ids = rows.keys.toList()
        stream.count("todos", ids.size.toLong())
        stream.preview("todos", ids.take(1).map(::change))
        stream.commit(ids.map(::change), mapOf("todos" to "${pulls.size}"))
        stream.caughtUp()
        live = stream
        try {
            awaitCancellation()
        } finally {
            cancelled.complete(Unit)
        }
    }

    override suspend fun push(batch: PushBatch) {
        for (write in batch.writes) {
            val title = write.data?.get("title")?.jsonPrimitive?.content
            if (title == "bad") throw PushRejectedException("no bad titles")
            val rev = rows[write.recordId]?.second ?: 0
            if (write.rev != rev + 1) throw PushConflictException(listOf(change(write.recordId)))
            assertEquals(JsonPrimitive(write.recordId), write.key)
            rows[write.recordId] = write.data?.let(todos::decode) to rev + 1
            batch.accept(listOf(write))
        }
    }
}

class SyncAdapterTest {
    @Test
    fun `syncs with a server of the app`() = test {
        val server = MemoryServer()
        server.rows["a"] = Todo("a", "from the server") to 1L
        val client = SyncClient.open(null, listOf(todos), listOf(server))
        val rows = client.collection(todos)
        client.start()
        val state = rows.pullState.first { it.caughtUp }
        assertEquals(1, state.pulled)
        assertEquals(1, state.total)
        assertEquals(listOf(Todo("a", "from the server")), rows.all())

        val rejected = async { client.events.filterIsInstance<SyncEvent.WriteRejected>().first() }
        yield()
        rows.insert(Todo("b", "mine"))
        rows.delete(Todo("a", ""))
        rows.insert(Todo("c", "bad"))
        assertEquals("no bad titles", rejected.await().reason)
        client.pendingWrites.first { it == 1L }
        client.discard(rejected.await().writeId)
        assertEquals(Todo("b", "mine") to 1L, server.rows["b"])
        assertEquals(null to 2L, server.rows["a"])

        // Another device was first: the local write is made again on top of its row.
        server.rows["b"] = Todo("b", "theirs", note = "kept") to 2L
        rows.updateFields(buildJsonObject { put("id", "b"); put("title", "mine again") })
        client.pendingWrites.first { it == 0L }
        assertEquals(3L, server.rows["b"]?.second)
        assertEquals(Todo("b", "mine again", note = "kept"), rows.get("b"))

        // A listener's change, from another thread, and a failure that starts the pull again.
        server.rows["d"] = Todo("d", "live") to 1L
        server.live!!.commit(listOf(server.change("d")), mapOf("todos" to "live"))
        rows.observe("d").first { it != null }
        server.live!!.fail(IOException("the connection broke"))
        server.cancelled.await()
        while (server.pulls.size < 2) delay(10)
        assertEquals(listOf(emptyMap(), mapOf("todos" to "live")), server.pulls.take(2))
        client.close()
    }

    @Test
    fun `each collection has its own server or none`() = test {
        val once = object : SyncAdapter {
            override val collections = listOf(members)
            override suspend fun pull(stream: PullStream) {
                assertEquals(listOf("members"), stream.collections)
                val gone = buildJsonObject { put("group", "g"); put("user", 2) }
                stream.commit(
                    listOf(
                        RemoteChange.save(members, Member("g", 1, "owner")),
                        RemoteChange.save("members", buildJsonObject { put("group", "g"); put("user", 2) }),
                        RemoteChange.delete("members", gone),
                    ),
                )
            }

            override suspend fun push(batch: PushBatch) = throw IOException("offline")
        }
        val drafts = syncCollection<Todo>("drafts")
        val server = MemoryServer(listOf(todos))
        val client = SyncClient.open(null, listOf(todos, members, drafts), listOf(server, once))
        val failed = async { client.events.filterIsInstance<SyncEvent.Failed>().first() }
        yield()
        client.start()
        // Returning from `pull` means caught up.
        client.collection(members).pullState.first { it.caughtUp }
        assertEquals(listOf(Member("g", 1, "owner")), client.collection(members).all())
        client.collection(drafts).insert(Todo("x", "stays here"))
        assertEquals(0, client.pendingWrites.first())
        client.collection(members).insert(Member("g", 3, "guest"))
        assertEquals("offline", failed.await().reason)
        assertEquals(1, client.pendingWrites.first())
        assertNull(server.rows["x"])
        client.close()

        val error = assertFailsWith<SyncException> {
            SyncClient.open(null, listOf(todos), listOf(MemoryServer(), MemoryServer()))
        }
        assertContains(error.message!!, "only one server")
    }
}
