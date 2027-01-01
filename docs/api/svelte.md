---
title: Svelte
frameworks: [svelte]
description: "The functions and the provider of @ez-kits/sync-client-svelte."
---

Functions for Svelte that belong to one sync client, or to one client per scope, such as the signed-in user. Requires Svelte 5.46.4 or newer, in components that use runes.

```bash
npm install @ez-kits/sync-client-svelte
```

See [Use it in your components](../guides/components.md) for how to use them.

## `createSyncClientSvelte`

```ts
import { createSyncClientSvelte } from "@ez-kits/sync-client-svelte";

export const { syncClient, useSyncClient, useLiveQuery } = createSyncClientSvelte({
  collections: [todosCollection],
  dbAdapter,
  syncAdapter,
});
```

`options` are exactly [`SyncClientConfig`](core.md#syncclientconfig). The function calls `createSyncClient(options)` once and returns the values below. They need no provider.

| Value | Type | Description |
| --- | --- | --- |
| `syncClient` | `SyncClient` | The client. Use it anywhere, also outside components. |
| `useSyncClient` | `() => SyncClient` | The same client, for components that should also work with a provider. |
| `useLiveQuery` | `(options) => UseLiveQueryResult` | A live query that stops when its component goes away. |
| `usePendingWrites` | `() => UsePendingWritesResult` | The client's pending (unpushed) writes, kept current. |
| `usePullState` | `(collections?) => UsePullStateResult` | The pull state of some collections, combined, kept current. |

## `createScopedSyncClientSvelte`

One client per scope, each with its own database and sync adapter. Use it when every user syncs their own part of the data into a local database of their own.

```ts
import { createScopedSyncClientSvelte } from "@ez-kits/sync-client-svelte";

export const { SyncClientProvider, useSyncClient, useLiveQuery } = createScopedSyncClientSvelte({
  createConfig: (uid: string) => {
    const dbStorage = createSqlJsDBStorage({
      key: `todos:${uid}`,
      engineOptions: { indexedDBName: `todos-sqljs:${uid}` },
      worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    });
    return {
      collections: [todosCollection],
      dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] }),
      syncAdapter: createTodoSyncAdapter(`users/${uid}/todos`),
    };
  },
});
```

| Option | Type | Description |
| --- | --- | --- |
| `createConfig` | `(scope: string) => SyncClientConfig` | The whole client config of a scope. Give each scope its own storage `key` and database name. Called each time a scope is opened, never while that scope's previous client is still closing. |

It returns `SyncClientProvider`, `useSyncClient`, `useLiveQuery`, `usePendingWrites` and `usePullState`, typed from the config that `createConfig` returns. The `use` functions throw outside `SyncClientProvider`. There is no `syncClient`, because clients exist only while a provider shows their scope.

### `SyncClientProvider`

| Prop | Type | Description |
| --- | --- | --- |
| `scope` | `string` | Which client to provide, such as the signed-in user's id. |
| `fallback` | `Snippet` | Shown while the scope's database opens. Default: nothing. |
| `children` | `Snippet` | Shown with the scope's client once its database is ready. Starts again when `scope` changes. |

- A client is created when its scope is first shown, and disposed when no provider shows that scope any more.
- Changing `scope` disposes the previous client, which stops its sync and closes its storage. The content starts again, so no component state crosses scopes.
- When the scope's database cannot open, the provider throws the error. Catch it with a `<svelte:boundary>`.
- Writes not yet pushed stay in the scope's database and are pushed when the scope is opened again.

## `useLiveQuery`

```ts
const todos = useLiveQuery({
  collections: ["todos"],
  query: (db, schema) => db.select().from(schema.todos).where(eq(schema.todos.listId, listId)),
});
```

| Option | Type | Description |
| --- | --- | --- |
| `collections` | collection names, or a function | Run again when these change. Leave it out to run again on any change. Pass a function when the list itself can change. |
| `query` | `(queryBuilder, querySchema) => T \| Promise<T>` | The ORM query. `$state`, a prop or other reactive state that it reads before its first `await` is tracked: a change runs the query again at once. |
| `isEqual` | `(previous: T, next: T) => boolean` | Whether two results are the same, so that the later one updates nothing. Default: `deepEqual`. |

The fields are reactive when you read them from the result, so do not destructure it.

| Result | Type | Description |
| --- | --- | --- |
| `data` | `T \| undefined` | The last successful result: kept when a run fails and while a changed input loads. `undefined` before the first one. |
| `isPending` | `boolean` | `true` until the first answer (a result or an error), and again as soon as an input changes. Runs after a write do not touch it. |
| `error` | `Error \| undefined` | Why the last run failed. The next success or a changed input clears it. |

A write that leaves the result unchanged updates nothing. See [Unchanged results](../guides/reading-data.md#unchanged-results) for what the default comparison sees.

## `usePendingWrites`

```ts
const writes = usePendingWrites();
```

The client's [`PendingWrites`](core.md#pendingwrites), kept current through `subscribePendingWrites`. The fields are reactive when you read them from the result, so do not destructure it. `isPending` is `true` until the outbox was first read. The counts are `0` until then.

## `usePullState`

```ts
const pull = usePullState(["sessions"]);
```

The [pull state](core.md#collectionpullstate) of `collections` (default: every pulled one), combined. Pass a function when the list can change, such as `usePullState(() => names)`. The fields are reactive when you read them from the result, so do not destructure it.

| Result | Description |
| --- | --- |
| `available` | Every collection's local data can be shown. |
| `caughtUp` | Every collection caught up. |
| `hasRemoteData` | `true` when any collection has remote data, `false` once all answered none. |
| `progress` | `pulled` summed. `total` summed once every collection has one. |
| `collections` | Each collection's own `CollectionPullState`. |

## Types

| Export | Description |
| --- | --- |
| `CreateSyncClientSvelteOptions` | Same as `SyncClientConfig`. |
| `CreateSyncClientSvelteResult` | The returned object. |
| `CreateScopedSyncClientSvelteOptions` | `{ createConfig }` |
| `CreateScopedSyncClientSvelteResult` | The scoped form's returned object. |
| `SyncClientSvelteFunctions` | The `use` functions that both forms return. |
| `ScopedSyncClientProviderProps` | The props of `SyncClientProvider`. |
| `UseLiveQuery` | The type of `useLiveQuery`. |
| `UseLiveQueryOptions` | `{ collections?, query, isEqual? }` |
| `UseLiveQueryResult` | `data`, `isPending` and `error`. |
| `UsePendingWritesResult` | `PendingWrites` and `isPending`. |
| `UsePullStateResult` | The result of `usePullState`. |
