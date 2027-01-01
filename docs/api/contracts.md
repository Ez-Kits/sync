---
title: Contracts for adapters
description: What a DB adapter and a sync adapter have to implement.
---

These types are for people who write an adapter. They come from `@ez-kits/sync-client-core`:

```ts
import type { BaseDBAdapter, SyncAdapter } from "@ez-kits/sync-client-core";
```

## DB adapter contract

Implemented by the Drizzle and TypeORM adapters. Implement it yourself to support another ORM: see [Custom DB adapter](../extending/custom-db-adapter.md).

```ts
interface DBAdapterOperations<C> {
  insert(collection, data): Promise<void>;
  update(collection, data): Promise<void>; // data contains the primary key
  delete(collection, id): Promise<void>;
  get(collection, id): Promise<Row>; // rejects when missing
  getOptional?(collection, id): Promise<Row | undefined>; // undefined only when missing; errors reject
  getMany(collection): Promise<Row[]>;
}

interface DBAdapterTransactionContext<C> {
  operations: DBAdapterOperations<C>; // CRUD inside the transaction
  native: unknown; // the adapter's own transaction handle
  sql: DBExecutor; // raw SQL in the same transaction; the client writes its outbox through it
}

interface BaseDBAdapter<C, TQueryBuilder, TQuerySchema> extends DBAdapterOperations<C> {
  queryBuilder: TQueryBuilder; // passed to live queries
  querySchema: TQuerySchema; // passed to live queries
  readonly dbStorage: DBStorage;
  initialize?(): Promise<void>; // called once the storage is ready and Ez Sync's tables exist
  close?(): Promise<void>; // called by dispose(), before the storage closes
  transaction<T>(
    fn: (tx: DBAdapterOperations<C>, context: DBAdapterTransactionContext<C>) => Promise<T>,
  ): Promise<T>;
  commitLocalMutation(options: {
    mutate: (context) => Promise<void>;
    persistOutboxEvent: (context) => Promise<void>;
  }): Promise<void>; // runs both in one transaction
}
```

`LocalMutationTransactionContext<C>` is an alias of `DBAdapterTransactionContext<C>`.

## Sync adapter contract

Implemented by `@ez-kits/sync-client-firebase` and `@ez-kits/sync-durable-object`. Implement it yourself for another backend: see [Custom sync adapter](../backends/custom.md).

```ts
interface SyncAdapter<C, N, TCheckpoint> {
  collections?: readonly N[]; // the collections it syncs; omitted: every one without its own adapter
  checkpointSerializer?: CheckpointSerializer<TCheckpoint>; // how its checkpoints are stored; default JSON
  pull(options: PullOptions<C, N, TCheckpoint>): void | (() => void) | Promise<void | (() => void)>;
  push(options: PushOptions<C, N>): void | Promise<void>;
}

interface PullOptions<C, N, TCheckpoint> {
  checkpoint?: Partial<Record<N, TCheckpoint>>; // the last saved checkpoint of each collection
  commitChanges(options: {
    changes: ChangeBusEvent<C, N>[];
    checkpoint: Partial<Record<N, TCheckpoint>>;
    preview?: boolean; // a preview batch: applied, not counted as progress; give it no checkpoint
  }): void;
  onError?(error: unknown): void; // report a listener failure; the pull is restarted with backoff
  onCaughtUp?(collections?: readonly N[]): void; // the backend's current state was delivered (default: all)
  onPreviewed?(options: { collection: N; hasData: boolean }): void; // a preview batch was delivered
  onCount?(options: { collection: N; total: number }): void; // how many changes the full pull delivers
}

interface PushOptions<C, N> {
  events: ChangeBusEvent<C, N>[]; // in commit order
  clientId?: string; // this database's random id: shared by its tabs, new after storage is wiped
  commitChanges(options: { events: ChangeBusEvent<C, N>[] }): Promise<void>; // acknowledge accepted events
}
```

- `clientId` is created on the first push and kept in the local change store's checkpoints under `ez_sync:client_id`, so no collection may use that name.
- `pull` opens a stream of remote changes starting at `checkpoint`. It returns a cleanup function that stops every listener.
- Batches of more than 200 changes commit in chunks, each in its own transaction, yielding to the event loop between them; only the last saves the checkpoint.
- `onCaughtUp`, `onPreviewed` and `onCount` take effect once the batches delivered before them have committed. An adapter that can't tell when it is caught up calls `onCaughtUp` after its first batch; one that never calls it never reports `caughtUp`.
- `push` resolves only once the backend durably accepted the events, and calls (and awaits) `commitChanges` for the accepted ones. Throw a `PushRejectedError` for a rejection that resending would meet again; throw anything else to retry.
- `revisionedCollections?: readonly N[]` on the adapter opts collections in to [revisions](../guides/revisions.md). Core sets `rev` on each pushed event of these; the adapter writes it, passes it back in `commitChanges`, and sets `rev` on pulled events. A push rejected because another device wrote first throws a `PushConflictError`. A pulled event without `rev` is handled as on any other collection.

| Type                                                   | Description                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `CheckpointSerializer<TCheckpoint>`                    | `{ serialize(checkpoint): string; deserialize(value): TCheckpoint }`            |
| `SyncAdapterFor<Collections, TCheckpoint>`             | The `SyncAdapter` for an array of collection configs: their data map and names. |
| `PullCheckpointMap<C, N, TCheckpoint>`                 | `Partial<Record<N, TCheckpoint>>`                                               |
| `PullCommitChangesOptions`, `PushCommitChangesOptions` | The `commitChanges` arguments above.                                            |
| `PushRejection<C, N>`                                  | `{ event: ChangeBusEvent; error: unknown; discard(): Promise<void> }`           |
| `ConflictResolution<C, N>`                             | `({ remote, local }) => "local" \| "remote" \| { data } \| Promise<...>`        |
| `SyncStatus`                                           | `"stopped" \| "starting" \| "syncing" \| "idle" \| "offline" \| "error"`        |

## Change events

```ts
type ChangeBusEvent<C, N> =
  | { type: "create"; collection: N; data: C[N]["create"]; eventId?: string }
  | { type: "update"; collection: N; data: C[N]["update"]; eventId?: string }
  | { type: "delete"; collection: N; id: C[N]["delete"]; deletedAt?: number; eventId?: string };
```

`eventId` is set on local events (it identifies the outbox entry). Events produced by a sync adapter's pull leave it out.

| Type                                              | Description                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ChangeBusEventDataMap`                           | `{ [collection]: { create; update; delete } }`: the payload types per collection. |
| `ChangeBusEventDataMapFromCollectionConfigMap<C>` | That map computed from your collections (adds `record`, the select model).        |
| `ChangeBusListener<C, N>`                         | `(events: ChangeBusEvent<C, N>[]) => void`                                        |
| `ChangeBusStream`                                 | `"local" \| "remote"`                                                             |
| `ChangeBusSubscribeStream`                        | `"local" \| "remote" \| "both"`                                                   |
| `ChangeBusSubscribeOptions`                       | `{ stream?: ChangeBusSubscribeStream }`                                           |

## Low-level exports

These are exported for adapter authors and tests. Applications do not need them.

| Export                                                                   | Description                                                                                                                        |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `ChangeBus`                                                              | The in-memory event bus the client uses (`publishLocal`, `publishRemote`, `publishLocalBatch`, `publishRemoteBatch`, `subscribe`). |
| `CollectionRuntime`, `CollectionRuntimeStorage`, `TransactionCollection` | The implementations behind `client.collections.<name>` and `tx.collections.<name>`.                                                |
| `deepEqual`                                                              | The default `isEqual` of `liveQuery`, for building your own on top of it.                                                          |
| `SyncClientImpl`                                                         | The class behind `createSyncClient`.                                                                                               |
| `SyncClient`, `SubscribeFn`, `LiveQueryFn`                               | Types of the client and its methods.                                                                                               |
