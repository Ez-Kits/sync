---
title: Your own backend
description: Write a sync adapter for a backend of your own.
buildsOn: [getting-started/quick-start]
---

This page is for the web client. Write the adapter for a mobile app in [Swift](../ios/own-server.md), [Kotlin](../android/own-server.md) or [React Native](../react-native/own-server.md).

No server yet? [A small server](rest-server.md) is one file that works with the adapter on this page.

A **sync adapter** connects Ez Sync to a backend. It is an object with two functions:

```ts
import type { SyncAdapter } from "@ez-kits/sync-client-core";

const syncAdapter: SyncAdapter<DataMap> = {
  pull({ checkpoint, commitChanges, onError }) {
    // Start listening for remote changes after `checkpoint`.
    // Call commitChanges({ changes, checkpoint }) for each batch.
    // Return a function that stops listening.
  },
  async push({ events, commitChanges }) {
    // Send `events` to the backend. Once it has saved them, await commitChanges({ events }).
  },
};
```

Ez Sync does everything else: the outbox, ordering, retries, conflict handling, checkpoints, multiple tabs. This page explains the contract, then builds a complete adapter for a REST API.

If a client-level adapter does not sync every collection, list the ones it does in `collections: ["todos", "projects"]`. It is then pushed the events of those only, and writes to the others stay local. Without the list it is pushed the events of every collection that has no adapter of its own, and must acknowledge them all: an event it skips stays in the outbox and is sent again on every push.

## The contract

### `pull(options)`

Ez Sync calls `pull` when sync starts (in the leader tab), and again after a failure.

| Option          | What it is                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkpoint`    | `{ [collection]: checkpoint }`: where the last saved pull stopped, per collection. A collection without a checkpoint starts from the beginning.                                       |
| `commitChanges` | Call it with `{ changes, checkpoint }` for every batch of remote changes. `checkpoint` is the new position of the collections in the batch.                                           |
| `onError`       | Call it when the listener fails (network error, permission error). Ez Sync stops this pull and calls `pull` again later, with backoff.                                                 |
| `onCaughtUp`    | Call it once the backend's current state was delivered, e.g. after the initial download. Pass the collections, or nothing for all. If you can't tell, call it after your first batch. |
| `onPreviewed`   | Optional. After a quick first batch sent with `commitChanges({ changes, checkpoint: {}, preview: true })`: `{ collection, hasData }`, whether the backend returned rows.              |
| `onCount`       | Optional. `{ collection, total }`: how many changes the full pull delivers, for progress.                                                                                             |

Rules:

1. **Start from the `checkpoint` you are given.** Not from a cursor you kept from an earlier `pull` call: that earlier batch may have failed to commit.
2. **Return a cleanup function that stops everything** (timers, sockets, listeners). Ez Sync calls it on `stopSync()`, when the tab loses leadership, and before retrying.
3. **Each change is an event** of a collection:
   - `{ type: "create" | "update", collection, data }`: `data` must contain the collection's **primary key**. Creates and updates are both applied as an upsert (update if the row exists, insert if not), so send the **full record** whenever you can.
   - `{ type: "delete", collection, id, deletedAt? }`.
4. **Checkpoints must be safe to resume from.** Changes with equal cursor values, and later updates of an already pulled record, must still be delivered. Prefer a server-assigned, strictly increasing cursor (a sequence number, or a timestamp plus id).
5. `commitChanges` returns nothing. Ez Sync queues batches and commits each, with its checkpoint, in one transaction. If one fails, Ez Sync calls your cleanup, drops later queued batches and calls `pull` again from the last saved checkpoint.
6. **Call `onCaughtUp`**, or apps waiting for `caughtUp` wait until their timeout. Ez Sync applies it once the batches you delivered before it have committed.
7. The checkpoint is stored as a string with `JSON.stringify` by default. If yours is not plain JSON, set `checkpointSerializer: { serialize, deserialize }` on the adapter; the client uses it for the collections the adapter syncs.

### `push(options)`

Ez Sync calls `push` with pending outbox events, oldest first, **one push at a time**.

| Option          | What it is                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| `events`        | The local writes to send, in commit order. Each has an `eventId`, unique per write.                            |
| `clientId`      | This database's random id, shared by its tabs and new after storage is wiped. Lets a server spot its resends.  |
| `commitChanges` | `await commitChanges({ events })` for events the backend **durably saved**. That removes them from the outbox. |

Rules:

1. **Resolve only after the backend saved the events**, and acknowledge only those. You may acknowledge in several steps (e.g. one call per batch you send) to make progress visible.
2. **Await `commitChanges`.** The next push reads the outbox after it settles. If it rejects, the push fails and is retried.
3. **Be idempotent.** After a network error, the same events can be pushed again even though the server already saved them. Use `eventId` (or idempotent writes like "set the record to this value") so a repeat is harmless.
4. **Keep the order** of events for the same record.
5. **Throw to fail.** See [Errors](#errors).

### Errors

| You throw...                                              | Ez Sync does                                                                                                                                                                                                                                                       |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PushRejectedError` (or any error with `permanent: true`) | The backend rejected the write and would reject it again (validation, permissions). Ez Sync splits the push into halves until it finds the rejected events, pushes the others, and **sets aside** the rejected ones (see [Handle rejected writes](../guides/rejected-writes.md)). |
| `PushConflictError` (collections with revisions)          | Another device wrote these records first. Ez Sync sends `error.events` (their server state, with `rev`) to the conflict resolver, stores each `rev` and pushes again.                                                                                              |
| Anything else                                             | A temporary failure. Ez Sync retries the push with exponential backoff, re-sending whatever is still in the outbox.                                                                                                                                                |

Mark an error permanent **only** when resending the same data cannot succeed until something changes (rules, sign-in, data). Network errors, timeouts, rate limits, server errors and expired tokens are temporary. When in doubt, do not mark it permanent: a wrongly retried write is just delayed, while a wrongly rejected one waits until the next retry.

For the narrowing to work, a push request should be **all-or-nothing**: if the backend rejects one event in a request, it saves none of them.

## Example: a REST API

The backend in this example has two endpoints. You find a complete one in [A small server](rest-server.md).

```text
GET  /sync/<collection>?since=<cursor>
     → 200 { "changes": [{ "id": "1", "deleted": false, "data": { ... } }, ...], "cursor": "42" }

POST /sync
     body { "events": [{ "eventId", "collection", "type", "id", "data" }, ...] }
     → 200 when every event is saved (events with a known eventId are skipped)
     → 403 / 422 when an event is rejected (nothing is saved)
```

The cursor is an opaque string from the server, for example the last change's sequence number. The adapter polls for changes. A WebSocket or server-sent events version has the same shape: open the connection in `pull`, call `commitChanges` per message, close it in the cleanup.

```ts file=src/rest-sync-adapter.ts
import {
  PushRejectedError,
  type ChangeBusEventDataMapFromCollectionConfigMap,
  type CollectionConfigMap,
  type CollectionNames,
  type PullCommitChangesOptions,
  type SyncAdapterFor,
} from "@ez-kits/sync-client-core";

/** One change, as the server sends it. */
interface RemoteChange {
  id: string;
  deleted: boolean;
  /** The full record; absent for deletes. */
  data?: Record<string, unknown>;
  deletedAt?: number;
}

export interface RestSyncAdapterOptions<C extends CollectionConfigMap> {
  baseUrl: string;
  /**
   * The collection configs to sync (the same objects given to the client); each maps to
   * `/sync/<name>`. The adapter takes its types and primary keys from them.
   */
  collections: C;
  /** How often to poll for remote changes. Default 5 seconds. */
  pollIntervalMs?: number;
  /** Headers for every request, e.g. an auth token. */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof fetch;
}

/** The checkpoint of a collection is the server's opaque cursor string. */
export type RestCheckpoint = string;

export function createRestSyncAdapter<C extends CollectionConfigMap>(
  options: RestSyncAdapterOptions<C>,
): SyncAdapterFor<C, RestCheckpoint> {
  type N = CollectionNames<C>;
  type DataMap = ChangeBusEventDataMapFromCollectionConfigMap<C>;
  type PulledEvent = PullCommitChangesOptions<DataMap, N, RestCheckpoint>["changes"][number];

  const { baseUrl, pollIntervalMs = 5000 } = options;
  const collections: N[] = options.collections.map((config) => config.name);
  const primaryKeys = new Map<string, string>(
    options.collections.map((config) => [config.name, String(config.primaryField)]),
  );
  const request = async (path: string, init: RequestInit = {}) => {
    const headers = { "content-type": "application/json", ...(await options.headers?.()) };
    return (options.fetch ?? fetch)(`${baseUrl}${path}`, { ...init, headers });
  };

  const toEvent = (collection: N, change: RemoteChange): PulledEvent =>
    (change.deleted
      ? { type: "delete", collection, id: change.id, deletedAt: change.deletedAt }
      : // Creates and updates are both upserts: send the full record, with its primary key.
        {
          type: "update",
          collection,
          data: { ...change.data, [primaryKeys.get(collection)!]: change.id },
        }) as PulledEvent;

  return {
    // Pushed the events of these collections only.
    collections,
    pull({ checkpoint, commitChanges, onCaughtUp, onError }) {
      // Pull rule 1: start from the checkpoint Ez Sync hands over.
      const cursors = { ...checkpoint } as Partial<Record<N, RestCheckpoint>>;
      let stopped = false;
      let caughtUp = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const pollOnce = async () => {
        for (const collection of collections) {
          const since = encodeURIComponent(cursors[collection] ?? "");
          const response = await request(`/sync/${collection}?since=${since}`);
          if (!response.ok) throw new Error(`Pull of ${collection} failed with ${response.status}`);
          const body = (await response.json()) as { changes: RemoteChange[]; cursor: string };
          if (stopped || body.changes.length === 0) continue;
          cursors[collection] = body.cursor;
          // The batch and its checkpoint are committed together, in one transaction.
          commitChanges({
            changes: body.changes.map((change) => toEvent(collection, change)),
            checkpoint: { [collection]: body.cursor } as Partial<Record<N, RestCheckpoint>>,
          });
        }
      };

      const loop = async () => {
        try {
          await pollOnce();
        } catch (error) {
          // Ez Sync stops this pull and starts a new one from the saved checkpoint, with backoff.
          if (!stopped) onError?.(error);
          return;
        }
        if (stopped) return;
        // Pull rule 6: everything the server had is delivered.
        if (!caughtUp) onCaughtUp?.();
        caughtUp = true;
        timer = setTimeout(loop, pollIntervalMs);
      };
      void loop();

      // Pull rule 2: the cleanup stops everything this pull started.
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },

    async push({ events, commitChanges }) {
      const body = events.map((event) => ({
        eventId: event.eventId, // push rule 3: lets the server skip a write it already saved
        collection: event.collection,
        type: event.type,
        id:
          event.type === "delete"
            ? event.id
            : (event.data as Record<string, unknown>)[primaryKeys.get(event.collection)!],
        data: event.type === "delete" ? undefined : event.data,
      }));
      const response = await request("/sync", {
        method: "POST",
        body: JSON.stringify({ events: body }),
      });

      // Rejected for good: the same events would be rejected again.
      if (response.status === 403 || response.status === 422) {
        throw new PushRejectedError(`The server rejected the write (${response.status}).`);
      }
      // Anything else that is not a success is retried with backoff.
      if (!response.ok) throw new Error(`Push failed with ${response.status}`);

      // Push rule 1: acknowledge only what the server saved. This removes it from the outbox.
      await commitChanges({ events });
    },
  };
}
```

### Use it

The adapter takes the collection configs, and `SyncAdapterFor<C, TCheckpoint>` computes its types from them, so no type argument is needed:

```ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { createRestSyncAdapter } from "./rest-sync-adapter";

const collections = [todosCollection, projectsCollection];

const client = createSyncClient({
  collections,
  dbAdapter,
  syncAdapter: createRestSyncAdapter({
    baseUrl: "https://api.example.com",
    collections,
    headers: async () => ({ authorization: `Bearer ${await getToken()}` }),
  }),
});

client.startSync();
```

A factory that is not given the configs cannot infer the types: TypeScript checks `createRestSyncAdapter({ ... })` before it has inferred anything from `collections` in the same object. Take the configs, or ask for the data map as a type argument.

### What the server must do

- **Pull:** return changes with a cursor greater than `since`, in cursor order, with the cursor of the last returned change. Include deletes (keep tombstones, or a change log) so offline devices learn about them.
- **Push:** apply the events of a request in order and atomically; skip events whose `eventId` was already applied; return `403` / `422` (and save nothing) when one is rejected.
- **Updates of unknown records:** save an `update` as a new record when its id is not there. This happens when an app [sends rows from before it had sync](../getting-started/quick-start.md#step-7%3A-sync-with-firestore).
- **Authorize** every request. Ez Sync sends whatever the user wrote locally.

## A fake adapter for tests

An in-memory adapter: it records pushes and lets a test deliver remote changes.

```ts file=src/memory-sync-adapter.ts
import type { ChangeBusEvent, ChangeBusEventDataMap, SyncAdapter } from "@ez-kits/sync-client-core";

export function createMemorySyncAdapter<C extends ChangeBusEventDataMap>() {
  const listeners = new Set<(changes: ChangeBusEvent<C>[]) => void>();
  const pushed: ChangeBusEvent<C>[] = [];
  const adapter: SyncAdapter<C> & {
    pushed: ChangeBusEvent<C>[];
    emit(changes: ChangeBusEvent<C>[]): void;
  } = {
    pushed,
    /** Deliver remote changes to every running pull. */
    emit(changes) {
      for (const listener of listeners) listener(changes);
    },
    pull({ commitChanges, onCaughtUp }) {
      const listener = (changes: ChangeBusEvent<C>[]) => commitChanges({ changes, checkpoint: {} });
      listeners.add(listener);
      onCaughtUp?.();
      return () => void listeners.delete(listener);
    },
    async push({ events, commitChanges }) {
      pushed.push(...events);
      await commitChanges({ events });
    },
  };
  return adapter;
}
```

```ts
const collections = [todosCollection];
type DataMap = ChangeBusEventDataMapFromCollectionConfigMap<typeof collections>;
const syncAdapter = createMemorySyncAdapter<DataMap>();
const client = createSyncClient({ collections, dbAdapter, syncAdapter });
client.startSync();

await client.collections.todos.insert({ id: "a", title: "A", completed: false, updatedAt: 1 });
// ...wait until syncAdapter.pushed has the event

syncAdapter.emit([
  {
    type: "create",
    collection: "todos",
    data: { id: "r", title: "Remote", completed: true, updatedAt: 2 },
  },
]);
// ...wait until getMany() returns both
```

Pushes and pulls are asynchronous: in tests, poll for the expected state (for example every 50 ms, up to a few seconds) instead of asserting right away.

## One adapter per collection

A collection can carry its own adapter (`defineDrizzleCollection({ ..., syncAdapter })`). It receives only that collection's events and checkpoint. The client-level `syncAdapter` never pushes that collection, and must not list it in its `collections`.

## Checklist

- [ ] `pull` starts from the given `checkpoint` and its cleanup stops every timer and listener.
- [ ] Pulled create/update `data` contains the primary key; deletes carry `id`.
- [ ] Changes with equal cursor values are not skipped.
- [ ] `push` resolves only after the backend saved the events, and awaits `commitChanges`.
- [ ] Pushing the same events twice is harmless.
- [ ] Permanent rejections throw `PushRejectedError`; everything else throws a normal error.
- [ ] Errors never include record data in their messages (they end up in logs and sync status).
- [ ] Round trip with two clients on two databases: a write in one appears in the other, including updates and deletes.

The Firestore adapter (`packages/client-firebase/src/firestore/create-sync-adapter-from-resolved.ts`) is a complete real-world example, with batching and error classification. For an adapter that talks to a server you write, with revisions, a WebSocket and an HTTP fallback, see `packages/sync-durable-object/src/client/adapter.ts` and the [Durable Objects guide](durable-objects.md).
