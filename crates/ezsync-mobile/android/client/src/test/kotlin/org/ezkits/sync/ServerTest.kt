package org.ezkits.sync

import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.yield
import kotlinx.serialization.Serializable
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals

/**
 * Two devices and the real Durable Object. `packages/sync-durable-object/tests-native` starts the
 * server and runs this with its address.
 */
@EnabledIfEnvironmentVariable(named = "EZSYNC_TEST_URL", matches = ".+")
class ServerTest {
    /** The `todos` table of `packages/sync-durable-object/tests-e2e/schema.ts`. */
    @Serializable
    data class ServerTodo(val id: String, val title: String, val done: Int = 0)

    private val todos = syncCollection<ServerTodo>("todos")
    private val user = "kotlin-${UUID.randomUUID()}"

    private suspend fun device(resolver: ConflictResolver? = null): SyncClient {
        var calls = 0
        val server = DurableObject(System.getenv("EZSYNC_TEST_URL")) {
            // The first token cannot be had: the client tries again.
            if (calls++ == 0) error("signed out")
            "$user:${System.currentTimeMillis() + 600_000}"
        }
        return SyncClient.open(null, listOf(todos), listOf(server), resolver = resolver)
    }

    @Test
    fun `two devices sync, resolve a conflict and hear about a refused write`() = test {
        val phone = device()
        val failure = async { phone.events.first { it is SyncEvent.Failed } as SyncEvent.Failed }
        yield()
        phone.start()
        assertContains(failure.await().reason, "signed out")
        phone.collection(todos).insert(ServerTodo("a", "from the phone"))
        phone.pendingWrites.first { it == 0L }

        val tablet = device { conflict ->
            val mine = conflict.local(todos)!!
            val theirs = conflict.remote(todos)!!
            Resolution.merge(todos, mine.copy(title = "${mine.title} and ${theirs.title}"))
        }
        tablet.start()
        val onTablet = tablet.collection(todos)
        assertEquals("from the phone", onTablet.observe("a").first { it != null }?.title)
        onTablet.pullState.first { it.caughtUp && it.hasRemoteData == true }

        // Both change the same record while the tablet is paused.
        tablet.pause()
        onTablet.update(ServerTodo("a", "tablet"))
        phone.collection(todos).update(ServerTodo("a", "phone"))
        phone.pendingWrites.first { it == 0L }
        tablet.start()
        assertEquals("tablet and phone", phone.collection(todos).observe("a").first { it?.title?.startsWith("tablet") == true }?.title)
        assertEquals("tablet and phone", onTablet.get("a")?.title)
        tablet.pendingWrites.first { it == 0L }

        val rejection = async { phone.events.first { it is SyncEvent.WriteRejected } as SyncEvent.WriteRejected }
        yield()
        phone.collection(todos).insert(ServerTodo("b", "bad"))
        assertEquals("todos", rejection.await().collection)
        assertEquals(listOf(rejection.await().writeId), phone.rejectedWrites())
        phone.retryRejected()
        phone.discard(rejection.await().writeId)
        phone.pendingWrites.first { it == 0L }
        assertEquals("bad", phone.collection(todos).get("b")?.title)

        phone.close()
        tablet.close()
    }
}
