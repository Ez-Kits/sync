---
title: PGlite storage
description: "Everything that @ez-kits/sync-client-storage-pglite exports."
---

Postgres ([PGlite](https://pglite.dev)) in a leader worker, persisted to IndexedDB. Dialect: `postgres`.

```bash
npm install @ez-kits/sync-client-storage-pglite @electric-sql/pglite
```

| Entry point                                  | Use it in            | Contents                                    |
| -------------------------------------------- | -------------------- | ------------------------------------------- |
| `@ez-kits/sync-client-storage-pglite`        | the page             | `createPGliteDBStorage`                     |
| `@ez-kits/sync-client-storage-pglite/worker` | the worker (or Node) | `openPGliteEngine`, `destroyPGliteDatabase` |

Guide: [Set up PGlite](../guides/storage-engines.md#pglite).

## `createPGliteDBStorage`

```ts
function createPGliteDBStorage(options: PGliteDBStorageOptions): DBStorage;
```

`createWorkerDBStorage` with `dialect: "postgres"`. Takes `worker`, `key`, `engineOptions`, `requestTimeoutMs` and `transactionTimeoutMs`, like [`createWorkerDBStorage`](storage.md#createworkerdbstorage).

### `PGliteEngineOptions`

| Option    | Type     | Description                                                                                                  |
| --------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `dataDir` | `string` | PGlite data directory, e.g. `idb://my-app` in the browser or a path in Node. Omit for an in-memory database. |

## `openPGliteEngine`

```ts
function openPGliteEngine(options?: OpenPGliteEngineOptions): Promise<PGliteEngine>;
```

Takes `PGliteEngineOptions` plus `pglite?: PGliteOptions` (extensions, debug, ...; set it in the worker, since it may not be plain data).

Returns a `PGliteEngine`: a `DBEngine` with `database`, the `PGlite` instance.

Behaviour:

- A `run` statement **without parameters** runs with `exec`, so it may contain several statements.
- `affectedRows` is reported for `all` / `get` queries.

## `destroyPGliteDatabase`

```ts
function destroyPGliteDatabase(options?: PGliteEngineOptions): Promise<void>;
```

Deletes the data of `dataDir`: the IndexedDB database `/pglite/<name>` for `idb://<name>`, or the OPFS directory for `opfs-ahp://<path>`. Does nothing for an in-memory database or data that does not exist. Throws for a file-system path (Node): delete that directory yourself. Pass it to the worker to enable `DBStorage.destroy()` and `client.destroy()`:

```ts
startDBStorageWorker<PGliteEngineOptions>({ open: ..., destroy: destroyPGliteDatabase });
```

With Vite, add `optimizeDeps: { exclude: ["@electric-sql/pglite"] }` to `vite.config.ts`.

## Types

`PGliteDBStorageOptions`, `PGliteEngineOptions` (both entry points), `OpenPGliteEngineOptions`, `PGliteEngine` (`/worker`).
