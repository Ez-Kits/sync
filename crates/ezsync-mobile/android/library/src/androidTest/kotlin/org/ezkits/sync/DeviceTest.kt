package org.ezkits.sync

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.test.assertContains
import kotlin.test.assertEquals

/** The engine and its bindings on Android itself; the client's own tests cover the rest. */
@RunWith(AndroidJUnit4::class)
class DeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val notes = SyncCollection("notes", kotlinx.serialization.json.JsonObject.serializer())

    private fun note(id: String) = kotlinx.serialization.json.buildJsonObject {
        put("id", kotlinx.serialization.json.JsonPrimitive(id))
    }

    @Test
    fun keepsRowsInTheAppsDatabaseFolder() = runBlocking {
        context.deleteDatabase("device-test.db")
        val client = SyncClient.open(context, "device-test.db", listOf(notes))
        client.collection(notes).insert(note("a"))
        client.close()
        val again = SyncClient.open(context, "device-test.db", listOf(notes))
        assertEquals(listOf(note("a")), again.collection(notes).all())
        again.close()
    }

    /** Reaches the network with TLS and calls back into Kotlin for the token and the error. */
    @Test
    fun connectsWithTls() = runBlocking {
        var tokens = 0
        val server = DurableObject("wss://example.com/sync") {
            tokens++
            "token"
        }
        val client = SyncClient.open(context, "tls-test.db", listOf(notes), listOf(server))
        val failed = launch {
            val event = client.events.first { it is SyncEvent.Failed } as SyncEvent.Failed
            assertContains(event.reason, "HTTP error")
        }
        kotlinx.coroutines.yield()
        client.start()
        withTimeout(30_000) { failed.join() }
        assert(tokens > 0)
        client.close()
    }
}
