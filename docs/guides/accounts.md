---
title: Accounts
description: Sign in, sign out, and keep one database for each user.
buildsOn: [getting-started/quick-start]
---

Ez Sync does not sign users in. Use the auth SDK of your choice, and give Ez Sync the user's id. Each user gets a local database of their own, so that one user never sees or sends the rows of another.

This page uses plain TypeScript and Firebase Auth. In components, [one client per user](components.md#one-client-per-user) does the same with a provider.

## One client for each user

Put the user's id in the storage `key`, in the name of the database, and in the path on the server:

```ts file=src/session.ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";
import { getFirestore } from "firebase/firestore";
import { todos } from "./db/schema";

const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });
const collections = [todosCollection];

function createUserClient(uid: string) {
  const dbStorage = createSqlJsDBStorage({
    key: `my-todos:${uid}`, // tabs of the same user share this database
    engineOptions: { indexedDBName: `my-todos-db:${uid}` },
    worker: () => new Worker(new URL("./db/worker.ts", import.meta.url), { type: "module" }),
  });
  return createSyncClient({
    collections,
    dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections }),
    syncAdapter: createFirestoreSyncAdapter({
      db: getFirestore(),
      collections: [
        defineFirestoreCollectionSyncAdapterConfig({
          collectionConfig: todosCollection,
          collectionPath: `users/${uid}/todos`,
          resolveRemoteId: (event) =>
            event.type === "delete" ? String(event.id) : String(event.data.id),
          createCheckpoint: () => null,
        }),
      ],
    }),
  });
}

export type UserClient = ReturnType<typeof createUserClient>;
let current: UserClient | undefined;

/** Opens this user's data, and starts to sync it. */
export function openUser(uid: string): UserClient {
  void closeUser();
  current = createUserClient(uid);
  current.startSync();
  return current;
}

/** Stops sync and closes the database. The data stays in this browser. */
export async function closeUser() {
  const closing = current;
  current = undefined;
  await closing?.dispose();
}
```

The worker is the one from the [quick start](../getting-started/quick-start.md#step-3%3A-the-database-worker). It creates the tables of every new database.

## Follow the sign-in

Open the client when a user signs in, and close it when they sign out:

```ts
import { getAuth, onAuthStateChanged } from "firebase/auth";
import { closeUser, openUser } from "./session";

onAuthStateChanged(getAuth(), (user) => {
  if (user) {
    showTodos(openUser(user.uid)); // your screens
  } else {
    void closeUser();
    showSignIn();
  }
});
```

Firebase tells every tab about a sign-in or a sign-out, so all tabs switch together. If your auth SDK does not do that, tell the other tabs yourself, for example with a `storage` event.

## What stays after sign-out

`dispose()` closes the database and keeps it. Writes that were not sent yet stay in it too. They are sent the next time this user signs in on this browser.

That is a good choice for a personal device. On a shared computer, anyone who can open the browser's dev tools can read the data, so delete it.

## Delete the data on sign-out

`client.destroy()` deletes the local database, in every tab. Send the waiting writes first:

```ts
import { PendingWritesError } from "@ez-kits/sync-client-core";
import type { UserClient } from "./session";

export async function deleteLocalData(client: UserClient): Promise<boolean> {
  try {
    await client.waitForPushed({ timeoutMs: 15_000 });
  } catch {
    // Offline, or too slow. destroy() finds what is left.
  }
  try {
    await client.destroy();
  } catch (error) {
    if (!(error instanceof PendingWritesError)) throw error;
    if (!confirm(`${error.pending.total} changes were not saved online. Delete them?`)) return false;
    await client.destroy({ ifPendingWrites: "discard" });
  }
  return true;
}
```

Call it **before** you sign the user out of the auth SDK. After that, the server rejects the waiting writes. See [Deleting the local database](syncing.md#deleting-the-local-database) for the details.

## When the session ends by itself

A server rejects the writes of a user whose session has ended. Ez Sync sets them aside and does not lose them. When the user signs in again, `startSync()` tries them at once. If your client was running all the time, call `client.retryRejectedPushes()`.

With [Durable Objects](../backends/durable-objects.md#5.-the-client) or a server of your own, the adapter asks your function for a token on every request. Return a fresh one each time.

## Next

- [Syncing](syncing.md): status, pending writes and the first download.
- [Per-user data in Firestore](../backends/firestore.md#per-user-data): the paths and the security rules.
