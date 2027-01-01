---
title: Upgrade the web client to 0.5
sidebarTitle: Upgrade to 0.5
description: What changes when you move from 0.4.
demo: false
---

From 0.5, the sync engine of `@ez-kits/sync-client-core` is written in Rust and ships as WebAssembly inside the package. The same engine powers the native [`ezsync`](https://github.com/Ez-Kits/sync/blob/main/crates/ezsync/README.md) crate. For most apps the upgrade is a version bump: collections, writes, queries, `startSync`, conflict resolution, the adapters and the storage engines keep their API and their types.

## What stays the same

- **Your data.** The local database keeps the same `ez_sync_*` tables at schema version 6. A database written by 0.4 opens, keeps its pending writes and goes on syncing from its saved checkpoint. A test checks this with a database written by 0.4.1.
- **Your code.** Every public API you call from an app is unchanged, and so are its TypeScript types.
- **Your backend.** Firestore, Realtime Database and Durable Object servers need no change. A 0.4 device and a 0.5 device can sync through the same backend.

## What changed

These are breaking only if you extended Ez Sync yourself.

| Removed                                                                                                                                                                                                                                                        | Instead                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ILocalChangeStore`, `AtomicLocalChangeStore` and their types (`StoredChangeBusEvent`, `PendingEventKey`, `RecordKey`, `SkippedRemoteEvent`, `RecordRevision`, `LocalChangeScope`, `APPLIED_EVENT_RETENTION_MS`)                                               | The engine keeps the outbox and the sync state itself. A custom outbox store is no longer supported.                                                                                                            |
| `BaseDBAdapter.localChangeStore`                                                                                                                                                                                                                               | Give each transaction context a `sql` executor that runs on the same transaction (for plain SQL, `tx` itself). Optionally implement `initialize()`. See [Custom DB adapter](../extending/custom-db-adapter.md). |
| `BaseSyncHandler`, `GlobalSyncHandler`, `CollectionSyncHandler`, `SyncHandler`                                                                                                                                                                                 | Internal now. Use `createSyncClient` and a [sync adapter](../backends/custom.md).                                                                                                                 |
| `executeLocalMutation`, `executeLocalMutations`, `isLocalMutationCommitted`, `createLocalMutationSink`, `toStoredChangeBusEvent`, `toChangeBusEvent`, `LocalMutation`, `CommittedLocalMutation`, `LocalMutationWriter`, `LocalMutationOutcome`, `MutationSink` | Write through collections or `client.transaction`.                                                                                                                                                              |

One behaviour changed:

- **Applied event ids** (the record that stops a retried write from applying twice) are pruned at most once an hour instead of on every write. They are still kept for at least a day.

## Bundling the engine

The engine is one file, `wasm/ezsync_wasm_bg.wasm` (about 80 KB gzipped), which the core loads with `new URL("../wasm/ezsync_wasm_bg.wasm", import.meta.url)`.

- **Vite, webpack 5 and Parcel:** nothing to do. They copy the file and rewrite the URL.
- **Other bundlers** (Rollup, esbuild): add their plugin for `new URL(..., import.meta.url)` assets, or copy the file next to the bundled core.
- **Node.js** (scripts and tests): the core reads the file from disk. Nothing to do.
- **Content Security Policy:** compiling WebAssembly needs `'wasm-unsafe-eval'` in `script-src`, in the page and in the worker.

## Speed

Measured with `scripts/bench/sync-bench.mjs` against 0.4.1, with Drizzle tables in memory:

| Engine | 1,000 writes   | 10,000 pulled changes |
| ------ | -------------- | --------------------- |
| sql.js | about 5% less  | about 9% less         |
| PGlite | about 12% less | about 35% less        |
