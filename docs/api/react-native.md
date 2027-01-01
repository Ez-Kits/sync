---
title: React Native
sidebarTitle: Sync client
description: Everything that @ez-kits/sync-client-react-native exports.
---

```ts
import {
  createSyncClientReactNative,
  durableObject,
  syncCollection,
} from "@ez-kits/sync-client-react-native";

export const todos = syncCollection<{ id: string; title: string }>("todos");
export const { syncClient, useRows, useLiveQuery } = createSyncClientReactNative({
  database: "app.db",
  collections: [todos],
  servers: [durableObject({ url: "https://my-app.example.com/api/sync", token: () => "token" })],
});
syncClient.start();
```

New here? Start with the [React Native quick start](../react-native/quick-start.md).

## `syncCollection`

`syncCollection<Todo>("todos")` describes a collection and the type of its rows. The first argument is its name on the server. The second has the options:

| Option  | Type                              | Meaning                                                                                                             |
| ------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `key`   | `string \| string[]`              | The field of the key, or several for a composite key. Default: `"id"`                                                |
| `table` | `string \| { name, booleans, json }` | The table that holds the rows, to query them. Default: none, rows are kept as JSON                               |

`booleans` and `json` list the columns that hold booleans, and lists or objects, when the table does not declare them as `BOOLEAN` or `JSON`.

## `createSyncClientReactNative`

Opens one client for the whole app. Returns it as `syncClient`, a [`SyncClient`](#syncclient), together with the [hooks](#hooks) that use it. They need no provider.

| Option            | Type                              | Meaning                                                                                      |
| ----------------- | --------------------------------- | -------------------------------------------------------------------------------------------- |
| `database`        | `string \| null \| DatabaseAdapter` | The file's name in the app's private storage. `null` keeps the data in memory. A [`DatabaseAdapter`](#databaseadapter) keeps it in your own database. Required. |
| `migrations`      | `string[]`                        | SQL that creates and changes the tables. Each runs once per database, in order. Not with a `DatabaseAdapter`. Default: none |
| `collections`     | `SyncCollection[]`                | The client's collections. Required.                                                          |
| `servers`         | `(DurableObject \| SyncAdapter)[]` | Where to sync. Default: none, only on the device                                             |
| `resolveConflict` | `(conflict) => Resolution`        | Decides conflicts, also as a promise. Default: local writes win                              |

One server at most can go without `collections`: it syncs those that no other server lists.

The client opens its database right away, and calls wait for that. `syncClient.ready` is a promise that rejects when the database cannot be opened.

A `Conflict` has `remote`, the server's change, and `local`, the row on the device, which is `undefined` when it was deleted here. A `Resolution` is `"local"`, `"remote"` or `{ data }`.

`createSyncClient(options)` returns only the client, for code without React.

## `createScopedSyncClientReactNative`

One client per scope, such as per signed-in user. See [Accounts](../react-native/accounts.md).

```ts
export const { SyncClientProvider, useSyncClient, useRows } = createScopedSyncClientReactNative({
  createConfig: (userId) => ({ database: `${userId}.db`, collections: [todos] }),
});
```

`createConfig` returns the options above for a scope. Give each scope a `database` of its own. It returns `SyncClientProvider` and the [hooks](#hooks), which throw outside the provider.

| Prop of `SyncClientProvider` | Type | Meaning |
| --- | --- | --- |
| `scope` | `string` | Which client to provide. Changing it closes the previous one and mounts `children` again. Required. |
| `fallback` | `ReactNode` | Shown while the database opens. Default: nothing |

Providers of the same scope share one client. When the database cannot open, the provider throws the error to the nearest error boundary.

## `durableObject`

| Option        | Type                              | Meaning                                                              |
| ------------- | --------------------------------- | -------------------------------------------------------------------- |
| `url`         | `string`                          | The URL of your sync route, `https://` or `wss://`. Required.        |
| `token`       | `() => string \| Promise<string>` | Gives the token that your Worker checks. Required.                   |
| `collections` | `string[]`                        | The names of the collections it syncs. Default: all the others       |

## `SyncAdapter`

The type of an adapter for your own server, the same as in [`@ez-kits/sync-client-core`](core.md). See [Your own backend](../backends/custom.md).

`push` can throw `PushRejectedError` for writes that the server will never take, and `PushConflictError` with what the server has when another device was first. After any other error, the writes are sent again.

## `DatabaseAdapter`

Keeps the client's data in a database that your app opened. It has one function, `transaction(work)`. Run `work` in one transaction that can write. Commit when it resolves, and roll back and throw when it rejects. The client asks for one transaction at a time.

`work` takes an object with two functions. Placeholders in the SQL are `?1`, `?2` and so on, and values are strings, numbers or `null`:

| Function             | What it does                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `execute(sql, args)` | Runs a statement that returns no rows.                                                     |
| `query(sql, args)`   | Runs a query. Resolves with an array of rows, each an array of values in column order.     |

The database needs SQLite 3.24 or newer.

`expoSqliteAdapter(connection)` is the adapter for expo-sqlite. Give it a connection that the app does not use itself, opened with `useNewConnection: true`.

## Drizzle

`@ez-kits/sync-client-react-native/drizzle` needs `drizzle-orm` in your app.

| Export                            | What it does                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `drizzleCollection(name, table)`  | A collection whose rows are kept in this SQLite table, with its key and types.                               |
| `createDrizzle(client, config)`   | A Drizzle database that reads the client's tables. `config` is Drizzle's own, such as `{ relations }`. It cannot write. |

Columns can be `text`, also with `mode: "json"`, `integer`, also with `mode: "boolean"`, `real` and `numeric`.

## Hooks

Both functions above return them, for the client that they open.

| Hook                               | Returns                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `useSyncClient()`                  | The client itself.                                                      |
| `useRows(todos)`                   | `{ data, isPending, error }` with every row.                            |
| `useRow(todos, key)`               | The same with one row, or `undefined` in `data` while there is none.    |
| `useLiveQuery(options)`            | The same with the result of `query`, read again after each change.      |
| `usePullState(todos)`              | A [`PullState`](#pullstate).                                            |
| `usePendingWrites()`               | How many writes the server does not have. `0` until known.              |

`data` keeps the last result when a later read fails.

The options of `useLiveQuery`:

| Option        | Type                 | Meaning                                                                                          |
| ------------- | -------------------- | ------------------------------------------------------------------------------------------------ |
| `query`       | `(client) => Result` | Reads what you need, also as a promise. Required.                                                |
| `collections` | `SyncCollection[]`   | Runs `query` again after a change to one of these. Default: every collection                      |
| `deps`        | `unknown[]`          | The values that `query` uses from the component. When one changes, the query starts over. Default: `[]` |

## `SyncClient`

| Member                                | What it does                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| `collection(todos)`                   | A [`CollectionClient`](#collectionclient), which reads and writes one collection.       |
| `write((writes) => …)`                | Saves several writes together, or none, with `insert`, `update` and `delete`.           |
| `query(sql, args)`                    | Runs a `SELECT` on the tables. Resolves with an array of objects.                       |
| `queryRows(sql, args)`                | The same, with each row as an array of values in column order.                          |
| `liveQuery({ collections, query, onData, onError })` | Calls `onData` with the result of `query` now, and after each change that gives another one. Returns a function that stops it. |
| `syncWhileVisible()`                  | Syncs while the app is on screen. Returns a function that stops it.                     |
| `start()`, `pause()`                  | Start and stop syncing yourself. Reads and writes keep working while paused.            |
| `pushNow()`                           | Tries to send waiting writes now.                                                       |
| `subscribe(listener)`                 | Calls `listener` with each [`SyncEvent`](#syncevent). Returns a function that stops it. |
| `pendingWrites()`                     | How many writes the server does not have.                                               |
| `observePendingWrites(onCount, onError)` | The same, now and after each change. Returns a function that stops it.               |
| `rejectedWrites()`                    | The ids of the writes that the server rejected since the client was opened.              |
| `retryRejected()`                     | Sends the rejected writes again.                                                         |
| `discard(writeId)`                    | Drops a rejected write. The row on the device keeps its value.                           |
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
| `writeRejected` | `writeId`, `collection`, `reason` | The server rejected a write for good.              |

A `Change` has the `type` (`"create"`, `"update"` or `"delete"`), `collection`, `recordId` and `data`.

## `PullState`

| Property        | Type                    | Meaning                                                                     |
| --------------- | ----------------------- | --------------------------------------------------------------------------- |
| `available`     | `boolean`               | The data was downloaded before, or just now, so there is something to show. |
| `hasRemoteData` | `boolean \| undefined`  | Whether the server has data for the collection. `undefined` until known.    |
| `caughtUp`      | `boolean`               | The server's current data is here.                                          |
| `progress`      | `{ pulled, total }`     | How many changes this download brought, and how many it will, if known.     |
| `lastPulledAt`  | `number \| undefined`   | When a download last brought something, in milliseconds since 1970.         |
