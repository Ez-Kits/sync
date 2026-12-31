---
title: Sync client
description: "createSyncClient, the client it returns, its errors and the collection types."
---

`@ez-kits/sync-client-core` has the sync client that your app talks to. It depends on no ORM, engine or backend.

```bash
npm install @ez-kits/sync-client-core
```

```ts
import { createSyncClient } from "@ez-kits/sync-client-core";

const client = createSyncClient({ collections, dbAdapter, syncAdapter });
```

This page has the sync client, its errors and the collection types. The rest of the package is on two more pages:

- [Storage](storage.md): `createWorkerDBStorage`, `startDBStorageWorker`, `createLocalDBStorage`, `DBStorage`, `DBEngine`
- [Contracts for adapters](contracts.md): `BaseDBAdapter`, `SyncAdapter`, `ConflictResolution`, `ChangeBusEvent`

## Sync client

### `createSyncClient`

```ts
function createSyncClient<C, DB, TCheckpoint>(
  config: SyncClientConfig<C, DB, TCheckpoint>,
): SyncClient<C, DB, TCheckpoint>;
```

Creates the client your app talks to. It starts initializing right away: it waits for `dbAdapter.dbStorage.ready`, creates Ez Sync's `ez_sync_*` tables (the outbox and the sync state) in that storage, then runs `dbAdapter.initialize?.()`. Every read, write, live query and sync waits for that.

Throws synchronously when `dbAdapter` is not a complete DB adapter (it needs `dbStorage` and `commitLocalMutation`), or when `syncAdapter.collections` lists a collection that has its own adapter.

### `SyncClientConfig`

| Option                 | Type                                 | Required | Description                                                                                                                                                                      |
| ---------------------- | ------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collections`          | `CollectionConfigMap` (an array)     | yes      | The collections. Must be the same ones passed to the DB adapter.                                                                                                                 |
| `dbAdapter`            | `BaseDBAdapter`                      | yes      | The DB adapter. The client keeps its outbox in the same `dbStorage`.                                                                                                             |
| `syncAdapter`          | `SyncAdapter`                        | no       | The backend for the collections it lists in `collections` (all of them when it lists none), except those with their own adapter. Writes no adapter syncs never enter the outbox. |
| `checkpointSerializer` | `CheckpointSerializer`               | no       | How pull checkpoints are stored as strings. Default: the serializer of the adapter that syncs the collection, else JSON.                                                         |
| `resolveConflict`      | `ConflictResolution`                 | no       | Decides conflicts (a remote change for a record with unpushed local writes). Default: local wins. See [Resolve conflicts](../guides/conflict-resolution.md).                   |
| `onSyncStatus`         | `(event: SyncStatusEvent) => void`   | no       | Called on every status change.                                                                                                                                                   |
| `onPushRejected`       | `(rejection: PushRejection) => void` | no       | Called once for each write the backend rejected for good. See [Handle rejected writes](../guides/rejected-writes.md).                                                                    |

### `SyncClient`

| Member                                                                                                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collections.<name>.insert(data)`                                                                         | Insert a record (with its primary key). Resolves when saved locally. Rejects with the ORM's unique-key error if the primary key exists; nothing is written.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `collections.<name>.update(data)`                                                                         | Update a record: its primary key plus the changed fields.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `collections.<name>.upsert(data)`                                                                         | Insert a full record if its primary key is missing, else update the row with its fields, in one transaction. The outbox event is the `create` or `update` that happened.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `collections.<name>.delete(id)`                                                                           | Delete a record by primary key (an object of the key fields for a composite key).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `collections.<name>.insertMany(records)`, `updateMany(patches)`, `upsertMany(records)`, `deleteMany(ids)` | The same writes for many records in one transaction: all or none. One outbox event per record, in order; live queries refresh once. An empty array does nothing.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `transaction(fn)`                                                                                         | Run `fn(tx)` in one local transaction. Writes through `tx.collections.<name>` (every method above) commit together with their outbox events, or not at all if `fn` throws; reads through it see them. Resolves to `fn`'s result. See [Transactions](../guides/collections-and-writes.md#transactions).                                                                                                                                                                                                                                                                                |
| `collections.<name>.get(id)`                                                                              | Read one record. Rejects if missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `collections.<name>.getMany()`                                                                            | Read every record of the collection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `query(fn)`                                                                                               | Run `fn(queryBuilder, querySchema)` once, when the database is ready. Resolves to its result; rejects when it or the database fails.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `liveQuery({ collections?, query, onData, onError?, isEqual? })`                                          | Run `query(queryBuilder, querySchema)` now and after every change to `collections` (or to any collection when omitted), one run at a time. `onData` gets the first result, then only results that differ from the last one by `isEqual` (default: `deepEqual`, by value; a result mutated in place equals itself); the first success after a failure is always delivered. `onError` gets a failed run, also a database that cannot open; without it the failure is an unhandled rejection. Returns a function that stops it: nothing further is delivered, even from a run in flight. |
| `subscribe(cb, options?)`                                                                                 | Listen to change events of every collection. Returns an unsubscribe function.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `subscribe(collection, cb, options?)`                                                                     | ...of one collection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `subscribe(collections[], cb, options?)`                                                                  | ...of several collections. `options.stream`: `"local"` (writes in this tab), `"remote"` (pulled changes and other tabs' writes) or `"both"` (default).                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `startSync()`                                                                                             | Start syncing (in a follower: ask the leader to sync). Also listens to `online` / `offline`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `stopSync()`                                                                                              | Pause syncing. Local reads and writes keep working.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `retryRejectedPushes()`                                                                                   | Push rejected writes now instead of after their backoff, e.g. after sign-in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dispose({ deleteDatabase?, ifPendingWrites? })`                                                          | `Promise<void>`. Stop sync, close the adapter (`dbAdapter.close?.()`), release the storage and all listeners for good. With `deleteDatabase: true`, delete the local database too, like `destroy()`.                                                                                                                                                                                                                                                                                                                                                                                  |
| `destroy({ ifPendingWrites? })`                                                                           | `Promise<void>`. Dispose and delete the local database (rows, outbox, checkpoints) in every tab sharing the storage `key`; the other tabs' clients are disposed. Rejects with a `PendingWritesError` while writes are unpushed and keeps the client running, unless `ifPendingWrites: "discard"`. Safe to call twice. Needs a storage worker with a `destroy` function. See [Deleting the local database](../guides/syncing.md#deleting-the-local-database).                                                                                                                          |
| `subscribeDestroyed(listener)`                                                                            | Called once the local database was deleted, by this tab or another one (status is then `stopped`); at once if it already was. Returns an unsubscribe function.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `role`                                                                                                    | `"leader"` or `"follower"`. Only the leader syncs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `subscribeRole(listener)`                                                                                 | Called now with the current role, then on every change. Returns an unsubscribe function.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `subscribeStatus(listener)`                                                                               | Called now with the current `SyncStatusEvent`, then on every change. Returns an unsubscribe function.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `getPendingWrites()`                                                                                      | `Promise<PendingWrites>`: the local writes the backend has not confirmed yet. Works in every tab, before `startSync()` and offline.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `subscribePendingWrites(listener)`                                                                        | Called with the `PendingWrites` once read, then whenever they change. Returns an unsubscribe function.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `waitForPushed({ timeoutMs? })`                                                                           | `Promise<void>`: resolves once every pending write except the rejected ones is pushed. Rejects with a `WaitForPushedError` when writes are pending while offline, after `timeoutMs`, or on `dispose()`.                                                                                                                                                                                                                                                                                                                                                                                 |
| `getPullState()`                                                                                          | The current `PullState`: each pulled collection's `CollectionPullState`. The same object until it changes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `subscribePullState(listener)`                                                                            | Called now with the `PullState`, then on every change. Every tab shows the leader's. Returns an unsubscribe function.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `waitForPulled({ collections?, until?, timeoutMs? })`                                                     | `Promise<void>`: resolves once the collections (default: every pulled one) are `available` or `caughtUp` (`until`, default `"caughtUp"`). Rejects with a `WaitForPulledError` after `timeoutMs`, when `stopSync()` is called meanwhile, or on `dispose()`; at once for a collection no adapter pulls.                                                                                                                                                                                                                                                                                 |
| `getCheckpoint(collection)`                                                                               | `Promise<TCheckpoint \| undefined>`: the last committed pull checkpoint.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `saveCheckpoint(collection, checkpoint)`                                                                  | `Promise<void>`: replace it; `undefined` removes it, so the next pull starts from scratch. Takes effect when the collection's pull (re)starts.                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### `PendingWrites`

```ts
interface PendingWrites {
  total: number; // outbox events not yet confirmed by the backend, rejected ones included
  rejected: number; // of those, set aside after a permanent rejection (onPushRejected)
  byCollection: Partial<Record<CollectionName, number>>; // total per collection; zeros left out
}
```

It counts **outbox events**, not records: two updates to one row count 2. `rejected` counts the writes the leading tab has set aside since it started; after a reload, a rejected write counts as rejected again once its next push is rejected. See [Syncing](../guides/syncing.md#pending-writes).

### `CollectionPullState`

```ts
interface CollectionPullState {
  available: boolean; // local data can be shown: pulled before on this device, preview committed, or caught up
  hasRemoteData: boolean | undefined; // the backend has rows; undefined until the preview or catching up answers
  caughtUp: boolean; // the backend's current state is applied; false again when the pull restarts or stops
  progress: { pulled: number; total: number | undefined }; // this pull stream; total when the adapter counts
  lastPulledAt: number | undefined; // ms: last committed batch, or catching up; not stored
}
```

`PullState` is `Record<CollectionName, CollectionPullState>` over the collections a sync adapter pulls. See [Syncing](../guides/syncing.md#first-sync-and-pull-state).

### `SyncStatusEvent`

```ts
interface SyncStatusEvent {
  status: "stopped" | "starting" | "syncing" | "idle" | "offline" | "error";
  error?: unknown; // when status is "error"; never contains document data
  changedAt: number; // epoch milliseconds
}
```

See [Syncing](../guides/syncing.md#sync-status) for what each status means.

## Errors

| Class                              | When                                                                                                                        | `retriable` |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `CoordinationUnavailableError`     | Web Locks or BroadcastChannel are missing; `ready` rejects with it.                                                         |             |
| `LeaderChangedError`               | The leader went away while a write or transaction was in flight. It may or may not have applied.                            | `true`      |
| `LeaderUnavailableError`           | No live leader answered.                                                                                                    | `true`      |
| `TransactionClosedError`           | The transaction was rolled back after idling too long, or is otherwise closed.                                              |             |
| `TransactionStatementError`        | A `BEGIN` / `COMMIT` / ... statement was sent.                                                                              |             |
| `DBStorageClosedError`             | The storage was closed.                                                                                                     |             |
| `DBStorageDestroyedError`          | The database was deleted, by this or another tab.                                                                           |             |
| `DBStorageDestroyUnsupportedError` | `destroy()` was called, but the storage worker has no `destroy` function.                                                   |             |
| `PendingWritesError`               | `destroy()` did not delete the database, because some writes are not pushed. `pending`: the `PendingWrites` it read.                                      |             |
| `DBStorageWorkerError`             | The storage worker failed to load; `ready` and every request reject with it.                                                |             |
| `PushRejectedError`                | Thrown by a sync adapter for a write rejected for good. Has `permanent: true`.                                               |             |
| `PushConflictError`                | Thrown by a sync adapter when another device wrote the records first. `events`: their server state, with `rev`. Not set aside. |             |
| `WaitForPulledError`               | `waitForPulled()` gave up. `reason`: `"timeout"`, `"stopped"` or `"disposed"`; `state`: the last `PullState`.               |             |
| `WaitForPushedError`               | `waitForPushed()` gave up. `reason`: `"timeout"`, `"offline"` or `"disposed"`; `pending`: the last `PendingWrites` read.    |             |

| Helper                                                   | Description                                                |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| `isRetriableError(error)`                                | `error.retriable === true`                                 |
| `isPermanentPushError(error)`                            | `error.permanent === true`                                 |
| `serializeError(error)` / `deserializeError(serialized)` | Move an error between contexts, keeping the classes above. |

`new PushRejectedError(message?, options?)` takes the standard `ErrorOptions` (`{ cause }`), and `new PushConflictError(events, message?, options?)` the same.

## Collections

You normally create collections with `defineDrizzleCollection` or `defineTypeOrmCollection`. Their shape:

```ts
interface CollectionConfig<TName, AdapterConfig, UpdateModel, InsertModel, SelectModel, PrimaryField, TCheckpoint> {
  name: TName;
  adapterConfig: AdapterConfig; // adapter-specific, e.g. { table } or { entity }
  primaryField: PrimaryField;
  syncAdapter?: SyncAdapter<...>; // a sync adapter for this collection only
}
```

| Type helper                            | Gives you                                                               |
| -------------------------------------- | ----------------------------------------------------------------------- |
| `CollectionConfigMap`                  | An array (or tuple) of collection configs.                              |
| `CollectionNames<C>`                   | The union of collection names.                                          |
| `ConfigForName<C, N>`                  | The config of collection `N`.                                           |
| `InferCollectionInsertModel<Col>`      | What `insert` accepts.                                                  |
| `InferCollectionUpdateModel<Col>`      | What `update` accepts.                                                  |
| `InferCollectionSelectModel<Col>`      | What `get` returns.                                                     |
| `InferCollectionPrimaryFieldType<Col>` | The primary key type: the field's type, or an object for a composite.   |
| `PrimaryFieldSpec<Model>`              | A primary field, or a non-empty ordered list of them.                   |
| `PrimaryKeyFields<PF>`                 | The fields a `PrimaryFieldSpec` names, as a union.                      |
| `PrimaryKeyValue<Model, PF>`           | The key value of a `PrimaryFieldSpec`.                                  |
| `CollectionUpdateModel<I, S, PF>`      | An update payload: key fields required, the others optional.            |
| `InferCollectionCheckpoint<Col>`       | The checkpoint type of the collection's own adapter.                    |
| `InferCheckpointMap<C>`                | The union of those, over all collections.                               |
| `TCollectionRuntime<Col>`              | The `insert / update / upsert / delete / *Many / get / getMany` object. |
| `SyncClientTransaction<C>`             | The `tx` of `client.transaction`: `{ collections }`.                    |
| `TCollectionRuntimeRecord<C>`          | `client.collections`.                                                   |
