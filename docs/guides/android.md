---
title: Android quick start
sidebarTitle: Quick start
description: Build a todo list for Android that works offline, in Kotlin.
demo: false
---

`ezsync-android` is a Kotlin library with the same sync engine as the web client. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your server.

In this guide you build a todo list that works offline, and then sync it. The finished app is in [examples/android](https://github.com/Ez-Kits/sync/tree/main/examples/android).

> [!WARNING]
> **The library is not released yet.** Its first version will be 0.5.1, so step 1 fails until then. To try it now, follow the README of the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/android), which builds the library from the source.

You need Android 6 (API level 23) or newer, and Kotlin 2.2 or newer.

## Step 1: add the library

Your rows are `@Serializable` classes, so you also need the Kotlin serialization plugin. Give it the version of Kotlin that your project uses:

```kotlin file=app/build.gradle.kts
plugins {
    kotlin("plugin.serialization") version "2.5.0"
}

dependencies {
    implementation("org.ez-kits:ezsync-android:0.5.1")
}
```

Add the permission to use the network to `AndroidManifest.xml`, for step 5:

```xml
<uses-permission android:name="android.permission.INTERNET" />
```

## Step 2: describe your todos

A **collection** is one kind of record that your app syncs. In Kotlin it is a class, and the collection's name on the server:

```kotlin file=Todo.kt
import java.util.UUID
import kotlinx.serialization.Serializable
import org.ezkits.sync.syncCollection

@Serializable
data class Todo(
    val id: String = UUID.randomUUID().toString(),
    val title: String,
    val completed: Boolean = false,
    val updatedAt: Long = System.currentTimeMillis(),
)

val todos = syncCollection<Todo>("todos")
```

The key is `id`, unless you [name other fields](../android/saving-data.md#use-a-key-of-several-fields). The property names must match the ones on the server.

## Step 3: open the client

Open one client in your `Application`, and keep it:

```kotlin file=MyApp.kt
import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import org.ezkits.sync.SyncClient
import org.ezkits.sync.open
import org.ezkits.sync.syncWhileVisible

class MyApp : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    lateinit var client: Deferred<SyncClient>

    override fun onCreate() {
        super.onCreate()
        client = scope.async { SyncClient.open(this@MyApp, "todos.db", listOf(todos)) }
        scope.launch { client.await().syncWhileVisible() }
    }
}
```

Name the class in `AndroidManifest.xml`, with `android:name=".MyApp"` on `<application>`.

`syncWhileVisible()` syncs while the app is on screen and pauses in the background. It has nothing to do yet, since there is no server until step 5. If the database cannot be opened, `await()` throws the reason and the app stops, so you see it while you develop.

## Step 4: show and add todos

`observe()` gives you every row now, and again after each change. In Jetpack Compose:

```kotlin file=MainActivity.kt
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import org.ezkits.sync.SyncClient

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as MyApp
        setContent {
            val client by produceState<SyncClient?>(null) { value = app.client.await() }
            client?.let { TodoList(it) }
        }
    }
}

@Composable
fun TodoList(client: SyncClient) {
    val rows = remember(client) { client.collection(todos) }
    val list by remember(rows) { rows.observe() }.collectAsStateWithLifecycle(emptyList())
    val scope = rememberCoroutineScope()

    Column(Modifier.safeDrawingPadding()) {
        Button({ scope.launch { rows.insert(Todo(title = "Buy milk")) } }) { Text("Add") }
        LazyColumn {
            items(list.sortedByDescending { it.updatedAt }, key = { it.id }) { todo ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(todo.completed, { checked ->
                        scope.launch {
                            rows.update(todo.copy(completed = checked, updatedAt = System.currentTimeMillis()))
                        }
                    })
                    Text(todo.title)
                }
            }
        }
    }
}
```

`collectAsStateWithLifecycle` is in `androidx.lifecycle:lifecycle-runtime-compose`.

Run the app, add a few todos, and start it again. They are still there.

## Step 5: sync

The server that comes with Ez Sync runs on Cloudflare: see [Durable Objects](../backends/durable-objects.md). One server can serve your Android, iOS and web apps. For any other backend, [write an adapter](../android/own-server.md).

Pass the server to `open`, in place of the call in step 3. Import `org.ezkits.sync.DurableObject` too:

```kotlin
client = scope.async {
    val server = DurableObject("https://my-app.example.com/api/sync") {
        signedInUser.idToken() // your auth provider
    }
    SyncClient.open(this@MyApp, "todos.db", listOf(todos), listOf(server))
}
```

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your code throws, Ez Sync tries again later.

Run the app again. The todos that you added before are sent too, and a todo that you add on another device appears by itself.

## Next steps

- [Show data](../android/reading-data.md): one row, live lists and the first download.
- [Query with SQL](../android/tables-and-sql.md): sort, filter and join on the device.
- [Save changes](../android/saving-data.md): several writes at once, or only some fields.
- [Conflicts and rejected writes](../android/conflicts-and-rejected-writes.md): when the server disagrees.
- [Accounts](../android/accounts.md): sign in, sign out, and one database for each user.
- [Fix common problems](../android/testing-and-troubleshooting.md), and test your code.
- [Kotlin API](../api/kotlin.md): everything the library exports.
