---
title: Tauri storage
description: "Everything that @ez-kits/sync-client-storage-tauri exports."
---

A native SQLite file in a Tauri 2 app, shared by the app's windows. This is the JavaScript half of the Tauri plugin `tauri-plugin-ezsync`. Dialect: `sqlite`.

```bash
npm install @ez-kits/sync-client-storage-tauri
cargo add tauri-plugin-ezsync --manifest-path src-tauri/Cargo.toml
```

Guide: [Tauri](../guides/tauri.md).

## `createTauriDBStorage`

```ts
function createTauriDBStorage(options: TauriDBStorageOptions): DBStorage;
```

| Option                 | Type                                | Default    | Description                                                                                         |
| ---------------------- | ----------------------------------- | ---------- | --------------------------------------------------------------------------------------------------- |
| `filename`             | `string`                            | required   | The database's file name in the app's data folder. Not a path.                                      |
| `migrate`              | `(engine) => void \| Promise<void>` | none       | Creates or upgrades your own tables. Runs whenever a window takes the lead, before its first query. |
| `key`                  | `string`                            | `filename` | Windows with the same key share one database.                                                       |
| `requestTimeoutMs`     | `number`                            | `10000`    | How long a follower waits for the leader before checking whether it is still there.                 |
| `transactionTimeoutMs` | `number`                            | `10000`    | An open transaction idle longer than this is rolled back.                                           |

`destroy()` works on this storage: it closes the database in every window and deletes its files.

## `openTauriEngine`

```ts
function openTauriEngine(options: TauriEngineOptions): Promise<DBEngine>;
```

Takes `filename` and returns a [`DBEngine`](storage.md#dbengine-and-related-types), to build a storage yourself.

Behaviour:

- Opening a file that is open already closes it for whoever had it, and rolls back their transaction.
- The file is in WAL mode with `synchronous = FULL`, so a committed write survives a power loss.
- A `run` statement **without parameters** may contain several statements.
- Parameters: `undefined` becomes `NULL` and booleans become `1` / `0`. `bigint`, `ArrayBuffer` and typed arrays work. Both `?` and `?1` placeholders work.
- Results: blobs are `Uint8Array`. Integers past 2^53 lose precision.

## `destroyTauriDatabase`

```ts
function destroyTauriDatabase(options: TauriEngineOptions): Promise<void>;
```

Deletes `filename` and its journal files, closing it first. Does nothing when there is none.

## The Rust half

`tauri_plugin_ezsync::init()` is the plugin with its defaults. `Builder::new().directory(path).build()` keeps the databases in another folder.

The permission `ezsync:default` allows every command. Leave out `ezsync:allow-destroy` by listing `ezsync:allow-open`, `ezsync:allow-exec` and `ezsync:allow-close` instead, if pages must not delete the database.

## Types

`TauriDBStorageOptions`, `TauriEngineOptions`.
