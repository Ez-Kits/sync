---
title: What you can replace
description: Which part to write yourself for which need.
---

This page is about the web client. For the native libraries, see your own server and your own database on [iOS](../ios/own-server.md), [Android](../android/own-server.md) and [React Native](../react-native/own-server.md).

Ez Sync is a set of layers connected by small contracts. To support something new, implement the contract of **one** layer; the rest keeps working.

```text
sync client ─────► SyncAdapter       ← "sync with my backend"
    │
DB adapter        (BaseDBAdapter)    ← "use my ORM / plain SQL"
    │
DB storage        (DBStorage)        ← rarely needed: the built-in coordination covers it
    │
DB engine         (DBEngine)         ← "use another database engine"
```

| I want to...                                                       | Build a...                                                        | Effort                                  |
| ------------------------------------------------------------------ | ----------------------------------------------------------------- | --------------------------------------- |
| Sync with my REST API, WebSocket server, Supabase, PocketBase, ... | [Sync adapter](../backends/custom.md)                            | Small: two functions, `pull` and `push` |
| Use another SQL engine (`node:sqlite`, a SQLite build of your own) | [DB engine](custom-db-storage.md)                                 | Small: one `exec` function              |
| Use another ORM (Kysely, MikroORM, ...) or plain SQL               | [DB adapter](custom-db-adapter.md)                                | Medium: create, read, update and delete |
| Share a database in a way the worker storage cannot                | [DBStorage](custom-db-storage.md#implementing-dbstorage-directly) | Large; usually not needed               |

## Before you start

- Read [How it works](../getting-started/concepts.md). The guarantees there are what your implementation must keep.
- The contracts are documented in [Storage](../api/storage.md) and [Contracts for adapters](../api/contracts.md), and the source of truth is `packages/client-core/src`. Each built-in package is a working example:

  | Contract     | Look at                                                                                       |
  | ------------ | --------------------------------------------------------------------------------------------- |
  | `DBEngine`   | `packages/client-storage-sqljs/src/engine.ts`, `packages/client-storage-pglite/src/engine.ts` |
  | DB adapter   | `packages/client-drizzle/src`, `packages/client-typeorm/src`                                  |
  | Sync adapter | `packages/client-firebase/src/firestore/create-sync-adapter-from-resolved.ts`                 |
  | Sync adapter | `packages/sync-durable-object/src/client/adapter.ts` (with its own server)                    |

- Keep provider-, ORM- and engine-specific code in its own package. The core never imports it.
