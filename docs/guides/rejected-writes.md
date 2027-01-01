---
title: Handle rejected writes
description: What happens to a write that the backend rejects.
buildsOn: [getting-started/quick-start, backends/custom]
---

Sometimes the backend **rejects** a write for good: security rules deny it, validation fails, or the user is signed out. Sending the same write again would fail again.

Ez Sync never drops such a write by itself. It **sets it aside**:

- The write stays in the outbox. The local row keeps its value.
- Later writes **of the same record** wait behind it, so the record's order is kept.
- Writes of **other records** keep syncing normally.
- The rejected write is retried after a growing delay (5 seconds, doubling up to 60 seconds), every time sync starts, and whenever you call `client.retryRejectedPushes()`.
- You are told about it once, through `onPushRejected`.

Errors that are **not** permanent (network down, server busy, expired token) are not set aside; they are retried with normal backoff.

## Get notified

```ts
const client = createSyncClient({
  collections: [todosCollection],
  dbAdapter,
  syncAdapter,
  onPushRejected: (rejection) => {
    console.warn("The server rejected a write:", rejection.event, rejection.error);
    showToast("Some changes could not be saved to the server.");
  },
});
```

`rejection` has:

| Field       | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| `event`     | The rejected write: `{ type, collection, data }` or `{ type: "delete", collection, id }`. |
| `error`     | The error the backend returned (for Firebase, a `PushRejectedError` with the code).      |
| `discard()` | Remove this write from the outbox for good.                                              |

## Common case: the user was signed out

With rules that require a signed-in user, every write made while signed out is rejected and set aside. Push them as soon as the user signs in:

```ts
import { getAuth, onAuthStateChanged } from "firebase/auth";

onAuthStateChanged(getAuth(), (user) => {
  if (user) client.retryRejectedPushes();
});
```

A retry starts by sending **one** rejected write. If it is rejected again, the retry stops there, so a client whose writes are all rejected costs only one request per retry.

## Writes that can never succeed

If a write will never be accepted (for example the user lost access to a project), discard it and fix the local data:

```ts
onPushRejected: async (rejection) => {
  if (isForever(rejection.error)) {
    await rejection.discard();
    // The local row still has the rejected value. Put it back in a valid state,
    // for example by re-reading the document from the server and writing it locally,
    // or by asking the user to edit and save again.
  }
},
```

- `discard()` removes the event as if the server had accepted it. Later writes of the record are then pushed.
- It does **not** undo the local row. That is your app's decision.
- If this tab is no longer the leader, `discard()` rejects with `LeaderChangedError` and the write stays in the outbox. The new leader will push it again and report a new rejection.

## For sync adapter authors

To mark a rejection as permanent, throw a `PushRejectedError` (or any error with `permanent: true`) from `push`. Ez Sync then narrows a rejected batch down to the single rejected write by pushing halves of it, in order, and sets aside only that one. See [Custom sync adapter](../backends/custom.md#errors).

## Good to know

- That a write was set aside is remembered only in the leader's memory. After a reload or a leader change, rejected writes are simply pushed again, and reported again if rejected. That is safe, since the server stored nothing for them.
- A write that is rejected every time delays the retries of other rejected records a little whenever it is the one being tried. Discard writes that can never succeed.
