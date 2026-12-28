---
title: React Native
description: Everything that @ez-kits/sync-client-react-native exports.
---

```ts
import { createSyncClient, durableObject, syncCollection } from "@ez-kits/sync-client-react-native";

const todos = syncCollection<{ id: string; title: string }>("todos");
const client = createSyncClient({
  database: "app.db",
  collections: [todos],
  servers: [durableObject({ url: "https://my-app.example.com/api/sync", token: () => "token" })],
});
client.start();
```

Guide: [React Native](../guides/react-native.md).

## `syncCollection`

`syncCollection<Todo>("todos")` describes a collection and the type of its rows. The first argument is its name on the server. The second is the key: a field name, or an array of them for a composite key. Default: `"id"`

## `createSyncClient`

| Option            | Type                              | Meaning                                                                                      |
| ----------------- | --------------------------------- | -------------------------------------------------------------------------------------------- |
| `database`        | `string \| null`                  | The file's name in the app's private storage. `null` keeps the data in memory. Required.     |
| `collections`     | `SyncCollection[]`                | The client's collections. Required.                                                          |
| `servers`         | `(DurableObject \| SyncAdapter)[]` | Where to sync. Default: none, only on the device                                             |
| `resolveConflict` | `(conflict) => Resolution`        | Decides conflicts, also as a promise. Default: local writes win                              |

One server at most can go without `collections`: it syncs those that no other server lists.

The client opens its database right away, and calls wait for that. `client.ready` is a promise that rejects when the database cannot be opened.

A `Conflict` has `remote`, the server's change, and `local`, the row on the device, which is `undefined` when it was deleted here. A `Resolution` is `"local"`, `"remote"` or `{ data }`.

## `durableObject`

| Option        | Type                              | Meaning                                                              |
| ------------- | --------------------------------- | -------------------------------------------------------------------- |
| `url`         | `string`                          | The URL of your sync route, `https://` or `wss://`. Required.        |
| `token`       | `() => string \| Promise<string>` | Gives the token that your Worker checks. Required.                   |
| `collections` | `string[]`                        | The names of the collections it syncs. Default: all the others       |

## `SyncAdapter`

The type of an adapter for your own server, the same as in [`@ez-kits/sync-client-core`](core.md). See [Your own backend](../backends/custom.md).

`push` can throw `PushRejectedError` for writes that the server will never take, and `PushConflictError` with what the server has when another device was first. After any other error, the writes are sent again.

## Hooks

| Hook                               | Returns                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `useRows(client, todos)`           | `{ data, isPending, error }` with every row.                            |
| `useRow(client, todos, key)`       | The same with one row, or `undefined` in `data` while there is none.    |
| `usePullState(client, todos)`      | A [`PullState`](#pullstate).                                            |
| `usePendingWrites(client)`         | How many writes the server does not have. `0` until known.              |

`data` keeps the last result when a later read fails.

## `SyncClient`

| Member                                | What it does                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| `collection(todos)`                   | A [`CollectionClient`](#collectionclient), which reads and writes one collection.       |
| `write((writes) => …)`                | Saves several writes together, or none, with `insert`, `update` and `delete`.           |
| `syncWhileVisible()`                  | Syncs while the app is on screen. Returns a function that stops it.                     |
| `start()`, `pause()`                  | Start and stop syncing yourself. Reads and writes keep working while paused.            |
| `pushNow()`                           | Tries to send waiting writes now.                                                       |
| `subscribe(listener)`                 | Calls `listener` with each [`SyncEvent`](#syncevent). Returns a function that stops it. |
| `pendingWrites()`                     | How many writes the server does not have.                                               |
| `observePendingWrites(onCount, onError)` | The same, now and after each change. Returns a function that stops it.               |
| `rejectedWrites()`                    | The ids of the writes that the server refused since the client was opened.              |
| `retryRejected()`                     | Sends the refused writes again.                                                         |
| `discard(writeId)`                    | Drops a refused write. The row on the device keeps its value.                           |
| `close()`                             | Stops syncing and closes the file.                                                      |

## `CollectionClient`

| Member                              | What it does                                                             |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `all()`, `get(key)`                 | Read every row, or one.                                                  |
| `observe(onRows, onError)`          | Every row, now and after each change. Returns a function that stops it.  |
| `observeRow(key, onRow, onError)`   | The same for one row.                                                    |
| `insert(row)`                       | Saves a new row.                                                         |
| `update(fields)`                    | Changes some fields. They must include the key.                          |
| `delete(key)`                       | Deletes a row, or does nothing if there is none.                         |
| `pullState`                         | How far the download is, as a [`PullState`](#pullstate).                 |
| `observePullState(listener)`        | The same, now and after each change. Returns a function that stops it.   |

A key is a string or a number. For a composite key, it is an object with its fields.

## `SyncEvent`

| `type`          | Other fields                      | When                                              |
| --------------- | --------------------------------- | ------------------------------------------------- |
| `localChanges`  | `changes`                         | This app's writes were saved.                     |
| `remoteChanges` | `changes`                         | Changes from the server were saved.               |
| `synced`        |                                   | The server took writes, or sent changes.          |
| `failed`        | `reason`                          | Syncing failed. The client tries again by itself. |
| `writeRejected` | `writeId`, `collection`, `reason` | The server refused a write for good.              |

A `Change` has the `type` (`"create"`, `"update"` or `"delete"`), `collection`, `recordId` and `data`.

## `PullState`

| Property        | Type                    | Meaning                                                                     |
| --------------- | ----------------------- | --------------------------------------------------------------------------- |
| `available`     | `boolean`               | The data was downloaded before, or just now, so there is something to show. |
| `hasRemoteData` | `boolean \| undefined`  | Whether the server has data for the collection. `undefined` until known.    |
| `caughtUp`      | `boolean`               | The server's current data is here.                                          |
| `progress`      | `{ pulled, total }`     | How many changes this download brought, and how many it will, if known.     |
| `lastPulledAt`  | `number \| undefined`   | When a download last brought something, in milliseconds since 1970.         |
