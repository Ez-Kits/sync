---
title: better-sqlite3 storage
description: "Everything that @ez-kits/sync-client-storage-better-sqlite3 exports."
---

Native SQLite ([better-sqlite3](https://github.com/WiseLibs/better-sqlite3)) in a Node.js process, saved to a file. Use it in scripts, servers and Electron's main process. It does not run in a browser. Dialect: `sqlite`.

```bash
npm install @ez-kits/sync-client-storage-better-sqlite3 better-sqlite3
npm install -D @types/better-sqlite3
```

better-sqlite3 13 ships one binary per platform that works in both Node.js and Electron, so there is nothing to rebuild for Electron.

Guide: [Node.js and tests](../guides/node-and-tests.md#keep-the-data-in-a-file).

## `createBetterSqlite3DBStorage`

```ts
function createBetterSqlite3DBStorage(options?: BetterSqlite3DBStorageOptions): DBStorage;
```

[`createLocalDBStorage`](storage.md#createlocaldbstorage) with this engine. The process that calls it is always the leader. Open a file from **one** storage at a time: two storages, or two processes, on one file do not see each other's changes and would both sync them.

| Option                 | Type                                | Default     | Description                                                                      |
| ---------------------- | ----------------------------------- | ----------- | -------------------------------------------------------------------------------- |
| `filename`             | `string`                            | in memory   | The database file. Its folder must exist.                                        |
| `migrate`              | `(engine) => void \| Promise<void>` | none        | Creates or upgrades your own tables. Runs on every open, before the first query. |
| `key`                  | `string`                            | `"default"` | Clients in one process with the same key share change notifications.             |
| `transactionTimeoutMs` | `number`                            | `10000`     | An open transaction idle longer than this is rolled back.                        |
| `databaseOptions`      | `Options` from better-sqlite3       | none        | Passed to better-sqlite3, for example `timeout` or `nativeBinding`.              |

`destroy()` works on this storage: it closes the database and deletes its file.

## `openBetterSqlite3Engine`

```ts
function openBetterSqlite3Engine(
  options?: BetterSqlite3EngineOptions,
): Promise<BetterSqlite3Engine>;
```

Takes `filename` and `databaseOptions`. Returns a [`DBEngine`](storage.md#dbengine-and-related-types) with `database`, the underlying better-sqlite3 `Database`. Use it to build a storage yourself.

Behaviour:

- A file is opened in WAL mode with `synchronous = FULL`, so a committed write survives a power loss. Change either with `engine.database.pragma(...)`.
- better-sqlite3 is synchronous: a slow query blocks the process while it runs.
- A `run` statement **without parameters** may contain several statements.
- Parameters: `undefined` becomes `NULL` and booleans become `1` / `0`. Both `?` and `?1` placeholders work.

## `destroyBetterSqlite3Database`

```ts
function destroyBetterSqlite3Database(options?: BetterSqlite3EngineOptions): Promise<void>;
```

Deletes `filename` and its journal files (`-journal`, `-wal`, `-shm`). Does nothing for an in-memory or missing database. Close the engine first.

## Types

`BetterSqlite3DBStorageOptions`, `BetterSqlite3EngineOptions`, `BetterSqlite3Engine`.
