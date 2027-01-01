---
title: Accounts on Android
sidebarTitle: Accounts
description: Sign in, sign out, and keep one database for each user.
---

Ez Sync does not sign users in. Use the auth SDK of your choice, and give its token to the server you sync with. Each user gets a database file of their own, so that one user never sees or sends the rows of another.

## Open the user's database

Put the user's id in the file name, and open the client after sign-in. Keep the session in your `Application`:

```kotlin file=Session.kt
import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import org.ezkits.sync.DurableObject
import org.ezkits.sync.SyncClient
import org.ezkits.sync.open
import org.ezkits.sync.syncWhileVisible

class Session(private val context: Context, private val scope: CoroutineScope) {
    private val current = MutableStateFlow<SyncClient?>(null)
    val client: StateFlow<SyncClient?> = current
    private var syncing: Job? = null

    suspend fun signedIn(user: User) {
        val server = DurableObject("https://my-app.example.com/api/sync") {
            user.idToken() // your auth SDK, which keeps it fresh
        }
        val opened = SyncClient.open(context, "todos-${user.id}.db", listOf(todos), listOf(server))
        syncing = scope.launch { opened.syncWhileVisible() }
        current.value = opened
    }

    suspend fun signedOut() {
        val old = current.value ?: return
        current.value = null
        syncing?.cancelAndJoin()
        old.close()
    }
}
```

`User` is your auth SDK's type. Show the sign-in screen while `client` is `null`, and give the client to your screens when it is there.

## Sign out

`close()` stops syncing and closes the file. The file stays on the device, with the writes that were not sent yet. They are sent the next time this user signs in.

Close the old client before you open the next user's. A closed client cannot be used, so take its screens away first, as `signedOut` does with `current.value = null`.

## Delete the user's data on sign-out

After `close()`, Android deletes the file and the ones that belong to it:

```kotlin
context.deleteDatabase("todos-${user.id}.db")
```

This also deletes writes that were never sent. Check `pendingWrites.first()` before you close, and ask the user if it is not zero.

## When the token runs out

Ez Sync asks your function for a token each time it connects, and again when the server says that the old one ran out. If the function throws, it tries again later. Writes that the server rejected while the user was signed out are sent again with `client.retryRejected()`.
