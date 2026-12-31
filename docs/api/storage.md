---
title: Storage
description: Open a database for one context or many tabs, and the engine contract.
---

```ts
import { createLocalDBStorage, startDBStorageWorker } from "@ez-kits/sync-client-core";
```

A **DB storage** is the shared database: one statement interface that works the same in every tab, whichever tab holds the engine.

## `createWorkerDBStorage`

```ts
function createWorkerDBStorage<TEngineOptions>(
  options: WorkerDBStorageOptions<TEngineOptions>,
): DBStorage;
```

Starts a storage worker for this context. All contexts with the same `key` elect one leader worker, which opens the engine; the others forward to it. The `create...Storage` functions of the storage packages call this for you.

| Option                 | Type                                    | Default     | Description                                                                                                                                                  |
| ---------------------- | --------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dialect`              | `"sqlite" \| "postgres"`                | required    | The SQL dialect of the engine.                                                                                                                               |
| `worker`               | `() => Worker \| MessageEndpoint`       | required    | Starts the worker. Its module must call `startDBStorageWorker`.                                                                                              |
| `key`                  | `string`                                | `"default"` | Contexts with the same key share one database.                                                                                                               |
| `engineOptions`        | `TEngineOptions` (structured-cloneable) | `undefined` | Passed to the worker's `open` function.                                                                                                                      |
| `requestTimeoutMs`     | `number`                                | `10000`     | How long a follower waits before probing the leader again, and how long to wait for a role before reporting `LeaderUnavailableError`. `ready` keeps waiting. |
| `transactionTimeoutMs` | `number`                                | `10000`     | Idle time after which the leader rolls back an open transaction.                                                                                             |

The storage releases leadership while the page is in the back/forward cache, and rejoins when it is restored.

## `startDBStorageWorker`

```ts
function startDBStorageWorker<TEngineOptions>(
  engine: OpenDBEngine<TEngineOptions> | DBEngineFactory<TEngineOptions>,
  scope?: DBStorageWorkerScope, // defaults to the worker's globalThis
): void;

interface DBEngineFactory<TEngineOptions> {
  open: OpenDBEngine<TEngineOptions>;
  destroy?: (engineOptions: TEngineOptions) => void | Promise<void>; // enables DBStorage.destroy
}
```

Call once at the top of the worker module. `open(engineOptions, { signal })` runs **only while this worker leads**, so it is the place for your migrations. `signal` is aborted when the worker stops leading.

`destroy(engineOptions)` deletes the database for `DBStorage.destroy()` and `client.destroy()`. It runs while no worker has the engine open, so it also deletes a database that fails to open. Every storage package exports one: `destroySqlJsDatabase`, `destroySqliteWasmDatabase`, `destroyWaSqliteDatabase`, `destroyPGliteDatabase`.

## `createLocalDBStorage`

```ts
function createLocalDBStorage(options: LocalDBStorageOptions): DBStorage;
```

A storage whose engine runs in this context, which is always the leader. For Node, tests, single-context apps, or engines already shared across tabs.

| Option                 | Type                                                     | Default                   |
| ---------------------- | -------------------------------------------------------- | ------------------------- |
| `dialect`              | `"sqlite" \| "postgres"`                                 | required                  |
| `open`                 | `(context: { signal }) => DBEngine \| Promise<DBEngine>` | required                  |
| `key`                  | `string`                                                 | `"default"`               |
| `transactionTimeoutMs` | `number`                                                 | `10000`                   |
| `destroy`              | `() => void \| Promise<void>`                            | none: `destroy()` rejects |

`destroy` deletes the database after the engine closed, for `DBStorage.destroy()`.

## `DBStorage`

```ts
interface DBStorage extends DBExecutor {
  readonly dialect: "sqlite" | "postgres";
  readonly key: string;
  readonly ready: Promise<void>; // this context can query, as leader or follower
  readonly role: "leader" | "follower";
  exec(query: DBQuery): Promise<DBQueryResult>;
  transaction<T>(fn: (tx: DBExecutor) => Promise<T>): Promise<T>;
  onRoleChange(listener: (role: DBRole) => void): () => void;
  onInvalidate(listener: () => void): () => void; // the leader changed: re-read everything
  onError(listener: (error: unknown) => void): () => void; // the engine failed to open, ...
  close(): Promise<void>;
  destroy?(): Promise<void>; // delete the database in every context, then close
  onDestroyed?(listener: () => void): () => void; // the database was deleted, here or in another context
}
```

- `transaction(fn)` runs every statement sent through `tx` in one transaction on the leader. The leader serves nothing else until it ends. The transaction commits when `fn` resolves and rolls back when it throws.
- A statement sent with `exec` while a transaction is open **waits for it to end**. Awaiting such a statement inside `fn` deadlocks until the transaction timeout.
- Never send `BEGIN` / `COMMIT` / `ROLLBACK` / `END` yourself (`TransactionStatementError`).
- `destroy()` tells every other context with the same `key` to close (their `onDestroyed` listeners run), waits for them (at most `requestTimeoutMs`), then deletes the data with the worker's `destroy` function and closes. It resolves once the data is gone, or at once if it already was. It rejects with `DBStorageDestroyUnsupportedError` when the worker has no `destroy` function. After a failed delete, the storage stays closed to queries, but you can call `destroy()` again. Use it without a client, for example to delete a database left behind by an interrupted flow. It does not check for unpushed writes: `client.destroy()` does.

## `DBQuery` and related types

```ts
interface DBQuery {
  sql: string;
  params: unknown[];
  method: "run" | "all" | "get"; // run: no rows; all: every row; get: only the first row
  rowMode?: "array" | "object"; // default "array"
}

interface DBQueryResult {
  rows: unknown[]; // "get" callers read rows[0]
  affectedRows?: number;
}

interface DBExecutor {
  exec(query: DBQuery): Promise<DBQueryResult>;
}
```

## `DBEngine` and related types

```ts
interface DBEngine extends DBExecutor {
  flush?(): Promise<void>; // make committed state durable; called after every commit and every write outside one
  close(): Promise<void>;
}

type OpenDBEngine<TOptions> = (
  options: TOptions,
  context: OpenDBEngineContext,
) => DBEngine | Promise<DBEngine>;

interface OpenDBEngineContext {
  readonly signal: AbortSignal; // aborted when this context stops leading
}
```

See [Custom DB storage](../extending/custom-db-storage.md) for the full engine contract.

## Other storage exports

| Export                                                                    | Description                                                                             |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `isTransactionControl(sql)`                                               | `true` for `BEGIN`, `START`, `COMMIT`, `END` and `ROLLBACK` (not `ROLLBACK TO`).        |
| `DBDialect`                                                               | `"sqlite" \| "postgres"`                                                                |
| `DBRole`                                                                  | `"leader" \| "follower"`                                                                |
| `MessageEndpoint`                                                         | `{ postMessage(message): void; onmessage }`: a `Worker`, `MessagePort` or worker scope. |
| `WorkerDBStorageOptions`, `LocalDBStorageOptions`, `DBStorageWorkerScope` | Option types of the functions above.                                                    |
| `DBEngineFactory`, `DestroyDBEngine`                                      | The `{ open, destroy }` argument of `startDBStorageWorker`, and its `destroy` function. |
| `DisposeOptions`, `DestroyOptions`                                        | Option types of `dispose` and `destroy`.                                                |
