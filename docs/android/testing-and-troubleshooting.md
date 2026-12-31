---
title: Testing and problems on Android
sidebarTitle: Testing and problems
description: Test your code without a server, and fix the common problems.
---

## Test without a server

The engine is native code, so these tests run on a device or an emulator, as [instrumented tests](https://developer.android.com/training/testing/instrumented-tests). Local unit tests cannot load it.

A `null` path keeps the data in memory, so each test starts empty and leaves nothing behind. Without servers, nothing is sent:

```kotlin file=app/src/androidTest/kotlin/TodoTest.kt
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.ezkits.sync.SyncClient
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TodoTest {
    @Test
    fun savesATodo() = runBlocking {
        val client = SyncClient.open(path = null, listOf(todos))
        val rows = client.collection(todos)
        rows.insert(Todo("1", "Buy milk"))

        assertEquals(listOf("Buy milk"), rows.all().map { it.title })
        client.close()
    }
}
```

## Test with a server that you control

A `SyncAdapter` in the test plays the server. This one keeps what the app sends:

```kotlin
class FakeServer : SyncAdapter {
    val pushed = mutableListOf<PendingWrite>()

    override suspend fun pull(stream: PullStream) {
        stream.caughtUp()
        awaitCancellation() // until the client pauses
    }

    override suspend fun push(batch: PushBatch) {
        pushed += batch.writes
    }
}
```

Pass it to `open`, and call `client.start()`. Pushes take a moment, so wait with `client.pendingWrites.first { it == 0L }` before you check `pushed`. Throw `PushRejectedException("Not allowed")` in `push` to test [rejected writes](conflicts-and-rejected-writes.md#handle-rejected-writes).

## See what sync does

The client does not write a log. Print its events while you develop:

```kotlin
scope.launch { client.await().events.collect { Log.d("sync", it.toString()) } }
```

## Writes do not reach the server

1. The client syncs: `syncWhileVisible()` runs in a coroutine that is not cancelled, or you called `start()`.
2. An event `SyncEvent.Failed` says what went wrong, such as a wrong URL or a token function that throws. The client tries again by itself.
3. An event `SyncEvent.WriteRejected` says that the server does not take the write.
4. A server syncs the collection. One that no server lists stays on the device.
5. The app has the `INTERNET` permission.
6. The emulator reaches a server on your computer at `10.0.2.2`, not at `localhost`. Android also blocks plain `http://` addresses unless your [network security configuration](https://developer.android.com/privacy-and-security/security-config) allows them.

## Opening the file fails

- **The file is already open.** One client per file. Open it in your `Application` and not in an activity, which Android starts again when the screen turns.
- **A migration failed.** The error says which SQL is wrong. Never change a migration that users already ran.

## Changes from another device do not appear

- The class's property names must match the fields on the server. A field that is missing needs a default value in the class.
- The app syncs only while it is on screen. Writes made before that are safe, and are sent when the app is open again.
- The record may have an unsent change on this device, which wins by default. See [Decide conflicts](conflicts-and-rejected-writes.md#decide-conflicts).
