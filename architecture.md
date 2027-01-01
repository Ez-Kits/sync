# EzSync architecture decisions

This file records the architecture decisions behind EzSync: what was decided, why, and what it costs. It explains why the API has the shape it has, not how to use it. Add a new entry when a decision changes, and mark the old one as superseded instead of rewriting it.

Each entry has a status (`Accepted`, `Accepted, amended by ADR-n`, `Superseded by ADR-n`), the date of the commit that introduced it, the context, the decision and its consequences.

## Overview

```
application
   │  collections, liveQuery, startSync / stopSync
   ▼
sync client (@ez-kits/sync-client-core)
   │  change bus · sync handlers (pull / push) · tab channel
   ├──────────────► SyncAdapter (provider: @ez-kits/sync-client-firebase, ...)
   ▼
DB adapter (ORM bridge: Drizzle, TypeORM)
   │  collection CRUD · local-change store (outbox, checkpoints, skipped remote events, revisions)
   ▼
DBStorage (contract: exec, transaction, dialect, role)
   │  leader election and forwarding across tabs
   ▼
DB engine (sql.js, SQLite WASM, wa-sqlite, PGlite), opened only by the leader
```

| ADR | Decision                                                                      |
| --- | ----------------------------------------------------------------------------- |
| 1   | Provider- and ORM-neutral core; integrations in separate packages             |
| 2   | Layered storage: DB adapter → `DBStorage` → engine                            |
| 3   | Every local mutation is atomic with its outbox writes                         |
| 4   | The local-change store owns its schema                                        |
| 5   | Outbox order comes from a database-assigned sequence                          |
| 6   | One leader per database, elected in workers; others forward to it             |
| 7   | Sync runs only in the leader context                                          |
| 8   | Retried mutations are recognised by a durable record of their event id        |
| 9   | Pushes are serialized and acknowledged only after durable acceptance          |
| 10  | Rejected writes are narrowed down and parked, never dropped                   |
| 11  | Pulled batches commit with their checkpoint, or are pulled again              |
| 12  | Conflicts are resolved in the pull transaction and reconciled with the outbox |
| 13  | Sync state lives in the database with the rows it describes                   |
| 14  | Checkpoint storage is internal; only serialization is configurable            |
| 15  | Conflict policies ship as a separate, provider-neutral package                |
| 16  | Firebase adapter classifies errors and acknowledges as it progresses          |
| 17  | TypeORM adapter transactions run on their own data source on SQLite           |
| 18  | Reads distinguish an absent record from a failed query                        |
| 19  | Browser engines: sql.js snapshots, SQLite WASM on OPFS SAH pool, PGlite       |
| 20  | Optional per-record revisions detect conflicts without device clocks          |
| 21  | One sync engine in Rust: WebAssembly in the browser, a crate for native apps  |

---

## ADR-1: Provider- and ORM-neutral core

- **Status:** Accepted, amended by ADR-21
- **Date:** 2026-10-24 (`SyncAdapter` API, 539c413)

**Context.** Applications pick their local database, ORM and backend independently. A core that imports Firebase or an ORM would force those dependencies on every user and couple sync logic to one provider's semantics.

**Decision.** `@ez-kits/sync-client-core` defines contracts only: collections, `BaseDBAdapter`, `ILocalChangeStore`, `DBStorage`, `SyncAdapter`, conflict resolution, and the runtime that drives them. ORM bridges (`sync-client-drizzle-adapter`, `sync-client-typeorm-adapter`), storage engines (`sync-client-storage-*`), providers (`sync-client-firebase`), framework bindings (`sync-client-react`) and conflict policies (`sync-client-conflict-resolution`) live in their own packages. Packages that support several dialects or providers expose one entry point each (`/sqlite`, `/pg`, `/sync-firestore`, `/sync-realtime-db`), so an app bundles only what it uses.

**Consequences.**

- A new backend or ORM is a new package implementing a core contract; core does not change.
- Provider-specific behaviour (checkpoint queries, tombstones, error codes) must be documented and tested in the provider package, not assumed by core.
- The contracts are the product: changing one is a breaking change across several packages.

## ADR-2: Layered storage behind a `DBStorage` contract

- **Status:** Accepted
- **Date:** 2026-10-28 (fc54085)

**Context.** Browser databases differ in how they persist (in-memory with IndexedDB snapshots, OPFS, IndexedDB data dir) and most allow a single holder. ORMs expect a driver. Mixing engine, coordination and ORM code makes every combination a special case.

**Decision.** Split storage into three layers:

- **Engine** (`DBEngine`): the real database, `exec`, optional `flush`, `close`. Opened only by the leader.
- **`DBStorage`**: one structured-cloneable statement interface (`exec`, `transaction`) with `dialect` (`sqlite` | `postgres`), `role`, readiness and invalidation events. It hides where the engine runs.
- **DB adapter**: turns a `DBStorage` into an ORM driver (Drizzle proxy drivers, a TypeORM driver), implements collection CRUD and the local-change store in the same database.

`createLocalDBStorage` runs an engine in the current context (Node, tests, single-context apps); `createWorkerDBStorage` runs it in a coordinated worker (ADR-6).

**Consequences.**

- Any adapter works with any engine of its dialect; adapters reject a storage of another dialect.
- ORMs must not manage transactions themselves: a bare `BEGIN`/`COMMIT` is rejected (`TransactionStatementError`). Drizzle users must not call `queryBuilder.transaction()`; TypeORM's transaction statements are mapped onto `dbStorage.transaction`.
- Statements sent outside an open transaction wait for it to end, so awaiting one inside the transaction deadlocks until the transaction timeout. Work inside a transaction goes through its handle.

## ADR-3: Every local mutation is atomic with its outbox writes

- **Status:** Accepted
- **Date:** 2026-10-25 (cb9a3d6)

**Context.** A local-first write has two parts: the row and the outbox event that will push it, which also protects it from being overwritten by a pull. If either part can persist without the other, a crash loses a write or pushes one that never happened locally.

**Decision.** `commitLocalMutation` is required on every adapter and runs the row mutation and the outbox append in one storage transaction. The change bus is notified only after commit. The sync client refuses adapters without a `DBStorage` or an `AtomicLocalChangeStore` (`atomicLocalMutationCapability: "atomic"`); there is no default outbox and no best-effort path.

**Consequences.**

- The outbox must live in the same database as the rows, which rules out keeping it in localStorage or a separate store.
- Adapter authors carry more responsibility, but core never has to repair a half-written mutation.
- A write to a collection no sync adapter covers would sit in the outbox forever, so it leaves none: its event is appended and deleted in the same transaction, which still records it as applied (ADR-8).

## ADR-4: The local-change store owns its schema

- **Status:** Accepted, amended by ADR-20 and ADR-21
- **Date:** 2026-10-29 (50443fe; extended by b322bb8)

**Context.** The outbox tables are library internals that change between versions. Asking applications to create and migrate them invites drift and broken upgrades.

**Decision.** Every store implements `initialize()`, which creates missing tables and records the schema version in `ez_sync_meta`. It must be idempotent and safe to run from several tabs at once. The sync client calls it once the storage is ready, in every context, and blocks every read, write, live query and sync on it. Tables: `ez_sync_events`, `ez_sync_applied_events`, `ez_sync_checkpoints`, `ez_sync_skipped_remote_events` and `ez_sync_revisions`.

**Consequences.**

- Applications migrate only their own tables.
- Every schema change needs an in-place upgrade step from each earlier version, run in one transaction, and a schema-version bump.
- A failed `initialize()` fails every operation and reports a sync `error` status rather than running against a partial schema.

## ADR-5: Outbox order comes from a database-assigned sequence

- **Status:** Accepted, amended by ADR-20
- **Date:** 2026-10-29 (50443fe)

**Context.** Ordering pending events by `createdAt` breaks across tabs (clock skew) and within one millisecond.

**Decision.** Each appended event gets an increasing `seq` from the database (`INTEGER PRIMARY KEY AUTOINCREMENT` on SQLite, a `BIGINT` identity on Postgres). Pending events are read in `seq` order. Since transactions run one at a time on the leader, `seq` is commit order across all tabs. Tables from older versions are rebuilt, numbering pending events in their old `createdAt, id` order.

**Consequences.** Custom outbox tables must provide a `seq` column. Event `id`s stay unique and remain the identity used for acknowledgement.

## ADR-6: One leader per database, elected in workers; others forward to it

- **Status:** Accepted
- **Date:** 2026-10-27 to 2026-10-28 (9741894, fc54085)

**Context.** sql.js snapshots and the OPFS SAH pool allow only one holder; two tabs opening them clobber each other. Every tab still needs to read and write.

**Decision.** Each tab starts a dedicated worker that calls `startDBStorageWorker(open)`. Workers compete for the Web Lock `ez-sync:db:<key>:leader`. The leader opens the engine; followers forward statements and transactions over `BroadcastChannel`.

- **Transactions are forwarded.** A follower runs its transaction itself; each statement carries the transaction id, and the leader serves no other context until it commits or rolls back. The leader rolls it back when the owning context dies (per-context Web Lock) or stays idle past `transactionTimeoutMs`.
- **Handover.** When the leader closes, crashes or enters the back/forward cache, the next worker reopens the persisted database. In-flight reads are re-sent; in-flight writes and transactions fail with the retriable `LeaderChangedError`, because the old leader may or may not have applied them.
- Without Web Locks or `BroadcastChannel`, `ready` rejects with `CoordinationUnavailableError` instead of running uncoordinated.

**Consequences.**

- Engines need no multi-tab support of their own.
- Every write may fail with `LeaderChangedError` and callers must handle an ambiguous outcome (ADR-8).
- A slow or hung transaction blocks every tab until it times out.
- Client-side coordination is not a substitute for server-side conflict detection.

## ADR-7: Sync runs only in the leader context

- **Status:** Accepted
- **Date:** 2026-10-28 (fc54085)

**Context.** If every tab pulled and pushed, the same events would be pushed several times and pulled batches would race.

**Decision.** Only the tab whose worker leads runs sync. A follower's `startSync()` sends a sync request to the leader. Committed changes are announced once over a `SyncTabChannel` by the context that committed them, so live queries in every tab refresh and the leader pushes followers' outbox events. A leader change triggers `onInvalidate`: notifications may have been missed, so contexts re-read everything. `stopSync()` and going offline pause sync but keep leadership; `dispose()` releases it.

**Consequences.** State held in the leader's memory (parked rejections, ADR-10) is lost on handover; anything that must survive a handover lives in the database (ADR-13).

## ADR-8: Retried mutations are recognised by a durable record of their event id

- **Status:** Accepted
- **Date:** 2026-10-29 (0eac801)

**Context.** After a `LeaderChangedError`, the sync client retries the mutation (up to 3 attempts). If the first attempt did commit, replaying it can overwrite a newer write. Checking the outbox is not enough: the event may already have been pushed and acknowledged.

**Decision.** `appendEvents` records each event `id` in `ez_sync_applied_events` in the mutation's transaction. The record outlives acknowledgement, and `hasAppliedEvent` answers whether the attempt landed. Records are pruned once they are `APPLIED_EVENT_RETENTION_MS` (24 hours) older than the newest appended event.

**Consequences.** One extra row per mutation, bounded by the retention window, which is far longer than any retry takes.

## ADR-9: Pushes are serialized and acknowledged only after durable acceptance

- **Status:** Accepted
- **Date:** 2026-10-25 to 2026-10-29 (ea4582a, 50443fe)

**Context.** Concurrent pushes can re-read events another push is about to acknowledge, and acknowledging before the provider has accepted a write loses it on failure.

**Decision.** A `SyncAdapter.push` resolves only after the provider durably accepted the events, and calls `commitChanges` only for accepted events. `commitChanges` deletes them from the outbox in one transaction, and returns a promise the adapter awaits. Core runs one push at a time and starts the next only after every acknowledgement of the previous one settled. Failures, including a failed acknowledgement, are retried with bounded exponential backoff, re-sending whatever is still in the outbox.

**Consequences.** Providers must make repeated pushes idempotent (stable ids, idempotent writes), since a push can be re-sent after a partial success. Throughput is bounded by one push in flight; providers can acknowledge progressively within one push (ADR-16).

## ADR-10: Rejected writes are narrowed down and parked, never dropped

- **Status:** Accepted
- **Date:** 2026-10-29 (19fa9fe, 03e8ac8)

**Context.** A write refused by security rules or validation fails on every retry. With serialized pushes (ADR-9) it would block every later write. Dropping it silently loses user data; a signed-out client would lose everything.

**Decision.**

- Adapters mark refusals that resending would meet again as permanent (`PushRejectedError` or `permanent: true`). Network, quota and authentication errors stay retriable.
- On a permanent failure core re-pushes the outbox in halves, in order, until each refused event is pushed alone. Accepted events are acknowledged. An event refused alone is **parked**: it stays in the outbox, and it and later events of the same record are held back so per-record order holds, while other records keep syncing.
- Parked events are retried after a backoff (5 s doubling to 60 s), on every sync start and on `client.retryRejectedPushes()`. A retry begins with a single **probe** event; if it is refused again the retry stops, so a client whose every write is refused costs one provider write per retry. The probe rotates through parked records so one unwritable event cannot block the others indefinitely.
- `onPushRejected` reports each parked event once. Only `discard()` removes one, transactionally, as if acknowledged.
- Parking lives in the leader's memory.

**Consequences.**

- Nothing leaves the outbox unless acknowledged or explicitly discarded.
- A "poison" event delays other parked records' retries whenever it is the probe, bounded by rotation; the application should `discard()` it and revert the local row.
- After a reload or leader change parked events are simply pushed again, which is safe because nothing was written for them.

## ADR-11: Pulled batches commit with their checkpoint, or are pulled again

- **Status:** Accepted
- **Date:** 2026-10-25 to 2026-10-29 (ea4582a, 2bde176)

**Context.** If a checkpoint advances past a batch whose local commit failed, those changes are never pulled again.

**Decision.** A pulled batch and its checkpoint commit in one transaction. If the commit fails (transaction timeout, leader change, database error, throwing resolver), core calls the stream's cleanup, drops every later batch of that stream including queued ones, and resubscribes from the last saved checkpoint. Listener failures reported through `onError` are retried with capped backoff; stopping sync cancels the retry.

**Consequences.** Provider `pull` must start from the checkpoint it is given, not from a cursor kept by an earlier subscription, and its cleanup must stop every listener. Checkpoint queries must handle equal cursor values and updates to existing records.

## ADR-12: Conflicts are resolved in the pull transaction and reconciled with the outbox

- **Status:** Accepted, amended by ADR-20
- **Date:** 2026-10-29 (2bde176, 19fa9fe)

**Context.** A remote change can arrive for a record with pending local writes. Choosing a side in the row alone leaves the outbox inconsistent: a `"remote"` choice would still push the stale local writes over it.

**Decision.** `resolveConflict` runs inside the pull transaction with `remote` and `local` and returns:

- `"local"` (the default with no resolver): skip the remote event; pending writes are pushed later and win.
- `"remote"`: apply it and discard the record's pending writes.
- `{ data }`: store `data` and replace the record's pending writes with one event that pushes it.

Records without pending writes always take remote changes. A skipped remote event is kept (ADR-13) and applied by the acknowledgement that leaves the record clean, because pull and push are independent streams: the server's echo of a pushed write, with server-assigned fields, may arrive before the push is acknowledged.

**Consequences.**

- The resolver must not query the database; that would wait on the transaction it runs in.
- An async resolver holds the pull batch and its checkpoint until it settles.
- A push already in flight cannot be recalled by a later decision; both sides converge once the pull delivers it back. Applications needing a deterministic winner should carry comparable version metadata.

## ADR-13: Sync state lives in the database with the rows it describes

- **Status:** Accepted
- **Date:** 2026-10-29 (b322bb8)

**Context.** Checkpoints were kept in localStorage and skipped remote events in memory. A database that was reset (in-memory sql.js, cleared IndexedDB, deleted on logout, new storage key) kept a checkpoint for rows it no longer had, so the next pull skipped them. A skipped remote event was lost on reload or leader change.

**Decision.** Checkpoints (`ez_sync_checkpoints`) and the latest skipped remote event per record (`ez_sync_skipped_remote_events`) are stored by the local-change store. Each pulled checkpoint is saved in the transaction that commits its rows; skipped events are written in the pull transaction and applied and removed in the acknowledgement transaction.

**Consequences.**

- Losing the database loses its checkpoints too, so the next pull starts over. Correct, at the cost of a full re-pull.
- Upgrading from localStorage checkpoints triggers one full re-pull per collection, which the outbox and conflict handling make safe.
- This supersedes the earlier `checkpointStorage` option and `createLocalStorageCheckpointStorage`.

## ADR-14: Checkpoint storage is internal; only serialization is configurable

- **Status:** Accepted
- **Date:** 2026-10-29 (241c041)

**Context.** Once checkpoints must commit in the pull transaction (ADR-13), a pluggable checkpoint store can only break that guarantee.

**Decision.** `CheckpointStorage` is internal and not exported. The only option is `checkpoint: { serialize, deserialize }`, defaulting to JSON, for checkpoints with non-JSON values such as a Firestore `Timestamp`. `client.getCheckpoint` / `saveCheckpoint` read and replace a checkpoint outside any pull transaction; `saveCheckpoint(collection, undefined)` forces a full re-pull.

**Consequences.** Less configuration and no way to misplace checkpoints. Applications with exotic checkpoint types must write a serializer.

## ADR-15: Conflict policies ship as a separate, provider-neutral package

- **Status:** Accepted
- **Date:** 2026-10-25 (b0dcfae)

**Context.** Common policies (last write wins, field merge, delete vs update) are reusable but opinionated; core should only define the resolver contract.

**Decision.** `@ez-kits/sync-client-conflict-resolution` exports `localWins`, `remoteWins`, `lastWriteWins`, `mergeFields`, `deleteVsUpdate` and `manualResolution`, all plain `resolveConflict` functions. Edge cases (`onMissingVersion`, `onTie`) are required options so they are chosen deliberately.

**Consequences.** There is no durable deferred-conflict state in core; an application that defers decisions stores and replays them itself.

## ADR-16: Firebase adapter classifies errors and acknowledges as it progresses

- **Status:** Accepted, amended by ADR-20
- **Date:** 2026-10-29 (4d374ce, 19fa9fe)

**Context.** Firebase limits batch sizes, reports refusals and transient failures through error codes, and needs deletes addressed to the same document as creates.

**Decision.**

- Firestore pushes commit in batches of up to 500 writes and acknowledge each before the next, so a failure leaves only its own and later events in the outbox. The Realtime Database adapter coalesces each record's events into one multipath `update`, splitting when paths would nest.
- `resolveDocumentId` / `resolveRecordId` address every event, deletes included.
- Permanent: Firestore `permission-denied`, `invalid-argument`, `out-of-range`, `failed-precondition`; RTDB `PERMISSION_DENIED` and synchronous SDK validation errors. Everything else, including `unauthenticated` and unknown codes, is retried rather than risk dropping a write.
- Deletes are tombstones by default (`deleted: true`, plus `deletedAt` on collections without revisions) so listeners propagate them.

**Consequences.** A signed-out client's writes are parked, not lost; apps call `retryRejectedPushes()` on sign-in. Authentication and security rules remain the host application's responsibility.

## ADR-17: TypeORM adapter transactions run on their own data source on SQLite

- **Status:** Accepted
- **Date:** 2026-10-29 (606408d)

**Context.** TypeORM's SQLite drivers share one query runner per data source, so every statement sent while an adapter transaction was open joined it. Live queries, `get`/`getMany` and the commit check of a retried mutation saw uncommitted pull data, and application writes made during a sync transaction rolled back with it.

**Decision.** The adapter's own transactions (`transaction`, `commitLocalMutation`, applying pulled changes) run on a second data source over the same `DBStorage`. Statements on the application-facing `db` wait for them like any statement outside a transaction (ADR-2). `db.destroy()` closes the second data source too; the next adapter transaction reopens it. On `db` itself, statements sent while one of its own transactions is open still join it, as on one SQLite connection.

**Consequences.** Adapter transactions are isolated from application queries on every dialect, at the cost of a second data source per adapter.

## ADR-18: Reads distinguish an absent record from a failed query

- **Status:** Accepted
- **Date:** 2026-10-24 (539c413)

**Context.** Sync decisions such as conflict detection and whether a mutation already committed depend on whether a row exists. Treating any database error as "not found" would turn a failed read into a wrong write.

**Decision.** Adapters should implement `getOptional`, which returns `undefined` only when the row is absent and rejects on database errors. `get` rejects when the row is missing. When `getOptional` is not implemented, core treats an explicit `undefined` from `get` as absence and propagates rejections; it never infers absence from an error.

**Consequences.** Adapter authors must keep "missing" and "failed" apart in both methods.

## ADR-19: Browser engines: sql.js snapshots, SQLite WASM on OPFS SAH pool, PGlite

- **Status:** Accepted
- **Date:** 2026-10-28 (fc54085)

**Context.** Each browser engine persists differently and accepts one holder, and some persistence options require cross-origin isolation headers that many hosts cannot set.

**Decision.** Ship one engine per package, each opened only by the leader's worker (ADR-6) through `startDBStorageWorker(open)`:

- **`sync-client-storage-sqljs`**: sql.js in memory, snapshotted to IndexedDB after every commit and every write outside a transaction (`DBEngine.flush`). A new leader reopens the last snapshot. Statements without parameters may contain several statements, to keep migrations simple.
- **`sync-client-storage-sqlite-wasm`**: the official SQLite WASM build on the `opfs-sahpool` VFS, which needs no COOP/COEP headers. The pool allows one holder per origin, so the leader releases it when it steps down.
- **`sync-client-storage-wa-sqlite`**: wa-sqlite with a VFS the application chooses: `OPFSCoopSyncVFS` (OPFS, synchronous build) or `IDBBatchAtomicVFS` (IndexedDB, asynchronous build). Each leader loads its own module and closes the VFS when it steps down.
- **`sync-client-storage-pglite`**: PGlite (Postgres dialect) persisted to IndexedDB (`idb://...`).

The application's worker module opens the engine and may run its own table migrations there.

**Consequences.** sql.js rewrites the whole snapshot on each commit, which costs more as the database grows; SQLite WASM writes incrementally to OPFS. Choosing an engine is a per-application trade-off between bundle size, write cost and dialect.

## ADR-20: Optional per-record revisions detect conflicts without device clocks

- **Status:** Accepted
- **Date:** 2026-11-08 (branch `feature/record-revisions`)

**Context.** Without a version on each record, any remote change to a record with pending writes counts as a conflict (ADR-12), including the server's echo of the device's own write. A stale echo can also overwrite a newer local write. Comparing `updatedAt` or `deletedAt` depends on device clocks, and an offline device can overwrite a write it never saw.

**Decision.** A collection can opt in to `rev`, a write counter per record that the backend's rules enforce (the first write is 1, each later one is the previous + 1). An adapter opts in through `SyncAdapter.revisionedCollections`; both Firebase adapters fill it from the per-collection `revisionField`. The field lives only on the server and is stripped from pulled rows. A pulled event carries it as `event.rev`.

- **Store.** `ez_sync_revisions` keeps the last seen `rev` per `(collection, recordId)`, read and written through `getRevision` and `upsertRevision`. A local delete keeps the row. `saveCheckpoint(collection, undefined)` removes the collection's rows in the same transaction, so a full re-pull applies its records again, except for records with pending events, whose pushes are numbered from the row.
- **Push.** Core numbers each record's pending events in outbox order, from stored + 1, on each attempt. The acknowledgement raises the stored `rev` in its transaction and never lowers it.
- **Pull.** A `rev` at or below the stored one is dropped. With no pending writes the event is applied and its `rev` stored. Within the pending writes' numbers it may be the device's own echo, so it is kept, and applied after the acknowledgement only if it is above the stored `rev` by then. Above that range it is a conflict for `resolveConflict`.
- **`"local"`.** The decision no longer skips the remote event: the remote row is applied, the pending writes are replayed over it (create replaces, update merges, delete deletes) and they stay pending. An update over a remote delete stays deleted; returning `{ data }` recreates the record.
- **Refused pushes.** When rules refuse a write, the adapter reads the refused records once. Any at an unexpected `rev` (a missing record counts as 0) throw `PushConflictError` with the server state as pulled-style events. Core does not park these: it runs them through the conflict path, stores the `rev` and pushes again. A `rev` equal to the stored one was already decided by a pull and skips the resolver. Any other refusal stays a rejected write (ADR-10).
- **Firebase writes.** Rules check every write of a Firestore batch or RTDB multipath update against the data before it, so a record with revisions is written once per batch or update. The RTDB adapter does not coalesce those records' events (ADR-16).
- **Unconfirmed local state.** Firestore skips documents with `hasPendingWrites`. RTDB has no such flag and raises child events before the server answers, so its adapter ignores a record's child events while its own write to that record is in flight.
- **Schema.** The local-change schema moves to version 5, and its idempotent create script adds `ez_sync_revisions` to databases at versions 2 to 4. The version 1 upgrade (the `seq` rebuild in ADR-5) is removed, because Ez Gym, the application this was built for, has no real users yet.

A transaction-based push and a stored copy of the server's row were rejected. The counter costs no extra reads in the normal case and one small local row per record.

**Consequences.**

- Collections that do not opt in behave as in ADR-12. Pulled events without a `rev`, such as a record removed without a tombstone, also take that path.
- Enforcement is the application's job: without the rules, nothing refuses a stale write. RTDB rules must use `.validate`, which a `.write` granted higher up cannot override and which does not run on removals, so revisions need tombstones.
- A device drops the echo of its own write, so server-only fields such as `serverTimestamp()` reach it only when another device changes the record.
- If a push was accepted but its acknowledgement was lost, the retry is refused and the device's own write comes back as a conflict. Every decision still converges.
- RTDB's `get` can answer from the listener's cache. If that cache is behind, or the read fails, a real conflict looks like a rejected write until the parked retry (ADR-10) reads it again.
- `ILocalChangeStore` gained three required methods, so custom stores must implement them. A local database still at version 1 must be deleted once; ADR-4's upgrade rule applies to every other version.

## ADR-21: One sync engine in Rust: WebAssembly in the browser, a crate for native apps

- **Status:** Accepted
- **Date:** 2026-12-25 (branch `feature/rust-core`)

**Context.** Native apps (Rust now, Swift and Kotlin later) need the same sync rules as the browser client: outbox order, parked writes, checkpointed pulls, conflict plans and revisions. Porting the TypeScript engine to each language would mean several engines that drift apart. The browser package must keep its API, its types and its bundle budget.

**Decision.** The rules move to `ezsync-core`, a Rust crate with no I/O of its own (`no_std` + `alloc`). Its host provides an SQL executor, transactions, a transport, a clock and timers.

- **Browser.** `@ez-kits/sync-client-core` loads the engine compiled to WebAssembly (`ezsync-wasm`, at most 80 KB gzipped) and keeps its TypeScript API. ORM adapters, storage engines, leader election, providers and React stay in TypeScript. The engine runs in the leader context only (ADR-7).
- **Native.** The `ezsync` crate hosts the engine on SQLite (rusqlite), with typed collections (`#[derive(Collection)]`), a change stream, pause and resume, and a WebSocket transport for the Durable Object server. The server stays in TypeScript.
- **Store.** The engine owns the `ez_sync_*` tables (ADR-4) in both dialects with hand-written SQL, so `ILocalChangeStore` and `BaseDBAdapter.localChangeStore` are removed. A DB adapter gives each transaction context a `sql` executor on the same transaction instead (ADR-3). The schema stays at version 6, so existing databases open unchanged.
- **Conformance.** Scenario files in `crates/ezsync-conformance` describe sync behaviour. The engine passes them natively, on sql.js and PGlite through WebAssembly, and through the native client.
- **Speed.** The browser binds the outbox inserts itself from a statement plan the engine writes, so a local write makes no round trip through WebAssembly per statement. Pulls look up pending writes only for records that have them.

**Consequences.**

- One implementation of every rule. A rule change lands once, with a scenario both hosts run.
- A custom outbox store is no longer possible.
- Bundlers must copy one `.wasm` file, and a Content Security Policy must allow `'wasm-unsafe-eval'`.
- `ezsync-core` must keep 100% line, function and region coverage (see `AGENTS.md`).
- Applied event ids are pruned at most once an hour of event time rather than on every write; they are still kept for at least `APPLIED_EVENT_RETENTION_MS`.

## ADR-22: Electron windows reach a native database in the main process through the worker protocol

- **Status:** Accepted
- **Date:** 2026-12-27 (branch `feature/electron-storage`)

**Context.** An Electron app can keep its data in a native SQLite file, but only its main process should open it: windows are sandboxed, and several may be open at once. The client, the ORM adapters and the sync adapters already run in a window as they do in a browser tab.

**Decision.** `sync-client-storage-better-sqlite3` provides the native engine and `sync-client-storage-electron` connects windows to it.

- **One node per window, in the main process.** Each window's storage opens a `MessagePort` to the main process, which runs `startDBStorageWorker` on it, as a worker would (ADR-19). The nodes elect a leader with the main process's own Web Locks and `BroadcastChannel`, so leadership, failover and rollback behave as between tabs (ADR-7). Electron 40 is the first release whose Node.js has Web Locks.
- **A port, not a relayed channel.** The port closes by itself when its window closes, reloads, navigates or crashes. That is the only signal the main process needs to release leadership and roll back an open transaction.
- **The page chooses only a `key`.** The main process picks the file and the engine's options. It refuses iframes, and by default pages that did not come with the app.
- **Sync stays in the leading window.** Running the client in the main process instead would need a second protocol for collections, live queries and conflict resolvers.

**Consequences.**

- An app without an open window does not sync. A hidden window is enough.
- better-sqlite3 is synchronous, so a slow query blocks the main process while it runs.
- Locks do not reach a second instance of the app, so the app must take Electron's single instance lock.

## ADR-23: Tauri windows elect a leader among themselves; a plugin runs the SQL

- **Status:** Accepted
- **Date:** 2026-12-27 (branch `feature/tauri-storage`)

**Context.** A Tauri app runs its pages in the system's webview and its native code in Rust. The official SQL plugin sends each statement to a connection pool, so `BEGIN` and the statements after it can reach different connections. EzSync needs a write and its outbox entry in one transaction.

**Decision.** EzSync ships a Tauri 2 plugin in `packages/client-storage-tauri`, laid out as [Tauri's plugin guide](https://v2.tauri.app/develop/plugins/) describes: the Rust crate `tauri-plugin-ezsync` in `src`, its permissions in `permissions`, and the npm package `@ez-kits/sync-client-storage-tauri` in `guest-js`. The Rust half runs statements on one rusqlite connection per database; the page uses it as an engine.

- **Leader election stays in the pages.** The windows share an origin, and the webviews have Web Locks and `BroadcastChannel`, so the storage node (ADR-7, ADR-19) runs in each page as it is. The page needs no worker, because the SQL runs in the Rust process.
- **Opening takes over.** The plugin gives each open a session. Opening the same file again ends the earlier session and rolls back its transaction, so the plugin does not have to notice that a window reloaded or crashed. A late statement from the old session is refused.
- **Pages name files, not paths.** The plugin accepts only a plain file name in one folder, by default the app's data folder. Tauri's capabilities decide which windows may use it.
- **Not the `ezsync` crate.** It keeps rows as JSON documents and has only the Durable Object transport, so TypeScript apps would lose their ORM tables and the Firebase adapters.
- **One version.** The crate and the npm package are released together under the npm package's version, separately from the crates in `crates/`.
- **rusqlite 0.32**, as in `ezsync`. It accepts the same SQLite library version as the official SQL plugin (sqlx 0.9), so an app can use both.

**Consequences.**

- An app without an open window does not sync. A hidden window is enough, as long as the system does not suspend its page.
- Every statement crosses from the page to Rust as JSON. Binary values travel as arrays of numbers, so large blobs are slow.
- The crate is a Cargo workspace of its own and is not covered by `cargo test --workspace` at the root. A CI job tests it with real windows on Linux and Windows.

## ADR-24: Swift and Kotlin apps call the native client on a thread of its own

- **Status:** Accepted
- **Date:** 2026-12-28 (branch `feature/ios-and-android`)

**Context.** The `ezsync` crate (ADR-21) gives Rust apps a client that lives on one thread and is generic over Rust types. iOS and Android apps need it from Swift and Kotlin, on any thread, with their own row types, live lists and app lifecycle. A React Native library is to wrap these two later.

**Decision.** `crates/ezsync-mobile` exports the client with UniFFI. A Swift package and an Android library in the same folder are the public API.

- **A thread per client.** The engine keeps its single-threaded design. Calls are messages to its thread and answer as async functions, so the app's main thread never waits for the database.
- **JSON across the boundary.** The rows are stored as JSON documents, so they cross as text. Each language maps them with its own tools, `Codable` and `kotlinx.serialization`. Both write absent values as `null`, because a missing field in an update means "unchanged".
- **A hand-written API over generated bindings.** The generated code follows the Rust interface and cannot have typed collections, `AsyncStream` or `Flow`. The libraries hide it, so the interface can change without breaking apps.
- **Live lists read again.** A change to a collection reads its rows again. Signals are merged while a read runs, so a slow screen skips states and never misses the last one.
- **One client per file.** Two clients on one file would push the same outbox. The engine refuses to open a file twice in a process.
- **Adapters in the app's language.** A client takes a list of servers: Durable Objects, and adapters written in Swift or Kotlin with the contract of the TypeScript `SyncAdapter`. A pull is one async function that runs until it is cancelled, instead of a cleanup function. Each server has its own channel, for the collections it lists or for the rest. A collection without a server stays out of the outbox.
- **No background sync.** The libraries pause when the app leaves the screen and resume when it returns. The outbox keeps every write in between.
- **One version.** The mobile libraries are released with the crates, because every change to the engine changes them. The Swift package is a tag that holds only the package, since Swift Package Manager wants it at the root of a repository.
- **Ring for TLS.** It adds less to an app than aws-lc and builds for phones without extra tools. It has no post-quantum key exchange.

**Consequences.**

- Reading a large collection copies all of it for each change. ADR-25 adds queries on the device.
- Numbers are JavaScript numbers, exact up to 2⁵³.
- Only the Durable Object transport is built in. Firestore and the Realtime Database need an adapter of the app.
- The Swift package builds for Apple devices on macOS only. Its tests also run on Linux.
- An app extension is another process and cannot share the app's file.

## ADR-25: Native rows live in the app's tables, and the app's database can hold them

- **Status:** Accepted
- **Date:** 2026-12-29 (branch `feature/native-database-adapters`)

**Context.** The native client kept rows as JSON documents, so an app could not filter, sort or join on the device. The web client has `liveQuery`, and a `dbAdapter` that runs on the app's own tables. Nothing for phones was published yet, but the `ezsync` crate was.

**Decision.**

- **A table is optional.** A collection with a table has its rows in columns, written in the same transaction as the outbox. Without one it keeps its documents, which need no schema. When it gets a table, its rows move there on open.
- **The engine writes the SQL for rows.** It reads the table's columns, leaves out fields without one, and updates only the fields it was given. SQLite has no booleans or lists, so those come from the declared type (`BOOLEAN`, `JSON`), from the collection, or in Kotlin from the row's class.
- **An adapter only runs SQL in a transaction.** On the web an adapter also implements every row operation. Here the engine does that, so an adapter for a library is about 40 lines.
- **The adapter asks the engine for statements.** In most libraries a transaction is a closure that runs from start to end on a thread of theirs. So the closure takes one statement after the other until the engine commits, and the engine never calls into the library. This fits closures that block (GRDB, SQLDelight) and those that suspend (Room).
- **A live query is any code.** It runs again after a commit to one of its collections. In the client's own database that code is `query` with SQL. In the app's database it is the app's library.
- **The engine hides its SQLite.** In an iPhone app everything is linked together, so the engine's own SQLite would replace the system's for other libraries, in part. The build leaves only the functions that Swift calls visible.
- **`query` only reads.** A write would not sync, so SQLite's own check refuses it.

**Consequences.**

- An app's database costs a round trip for each statement: about six times the time of the client's own for 10,000 rows in a debug build.
- Tables have no foreign keys between synced collections, because rows arrive in any order.
- A field that got its column later is empty until the server sends the row again, as on the web.
- `Client::row`, `rows` and `query` of the crate answer at once, and so only work with its own database. `fetch_row` and `fetch_rows` work with both.

## ADR-26: React Native drives the native client with messages

- **Status:** Accepted
- **Date:** 2026-12-28 (branch `feature/react-native`)

**Context.** React Native apps should use the engine of the iOS and Android libraries (ADR-24). Hermes, its JavaScript engine, has no WebAssembly, so `@ez-kits/sync-client-core` cannot run there. The engine also calls the app: for tokens, conflicts and the app's own sync adapters. A native module can send events to JavaScript, but cannot call a function and wait for its promise.

**Decision.** `crates/ezsync-mobile` exports a `Bridge`: a client behind one channel of JSON messages. `@ez-kits/sync-client-react-native` in `packages/client-react-native` is the other end of it.

- **The native modules carry text.** They have one method and one event, and no logic. What could differ between the platforms is in Rust and TypeScript, where it is tested on any computer: the package's native tests run it on the real engine without a phone.
- **Requests have ids.** The engine asks for a token, a decision, a pull or a push with an id, and JavaScript answers later. A cancel message ends a pull.
- **Not a wrapper of the Swift and Kotlin APIs.** Their typed rows and async sequences would have to be taken apart again, once per platform.
- **The web's `SyncAdapter`.** The type is copied, not imported, so an adapter or a conflict policy written for the web client fits, and the package has no dependency on the core.
- **A module in Java.** Apps compile with the Kotlin that their React Native version brings. Java has no such limit. The Kotlin libraries are built for Kotlin 2.2 and newer for the same reason.
- **Live queries are in JavaScript.** The engine runs the SQL (ADR-25) and tells what changed; the package runs the app's query again. So a query can be any code, such as Drizzle or the app's own library.
- **The app's own database.** A transaction is one request. JavaScript then asks for one statement after the other, each time with the rows of the last one, until the engine says to commit. A client opens outside the bridge's loop, since that already runs statements.
- **Drizzle without the web adapter.** `@ez-kits/sync-client-drizzle-adapter` needs the core. Here the engine writes the rows, so `drizzleCollection` only describes the table and `createDrizzle` only reads.
- **The same form as the web packages** (ADR-27). `createSyncClientReactNative` returns the client with hooks that use it, and `createScopedSyncClientReactNative` a provider for one client per scope. The code that opens and closes scopes is a copy of the one in the core, for the same reason as `SyncAdapter`.
- **One version.** The package pins the Swift package and the Android library of its own version, because both ends of the channel change together.

**Consequences.**

- Every row crosses as JSON, and a live list reads its collection again after a change. Reads are merged while one runs, and unchanged rows keep their identity, so React renders only what changed.
- A reload of the JavaScript closes the engine. A new one waits until the old one released its files.
- The web's ORM adapters and the Firebase adapters need the core, so they do not run in React Native.
- In the app's own database, each statement crosses to JavaScript and back.
- iOS needs CocoaPods, whose React Native helper adds the Swift package to the app.

## ADR-27: Framework packages share their logic, and each keeps the reactivity of its framework

- **Status:** Accepted
- **Date:** 2027-01-01 (branch `feature/vue-svelte-solid`)

**Context.** `@ez-kits/sync-client-react` held more than React code: when a live query is pending, what happens to an error, how several pull states combine, and how one client per user opens and closes. Packages for Vue, Svelte and Solid need the same rules.

**Decision.** The rules are in `@ez-kits/sync-client-core/bindings`, and `sync-client-react`, `-vue`, `-svelte` and `-solid` connect them to their framework.

- **The same names everywhere.** Each package has `createSyncClient<Framework>`, `createScopedSyncClient<Framework>`, `useLiveQuery`, `usePendingWrites`, `usePullState` and `useSyncClient`, so one guide covers all four.
- **No dependency list outside React.** Vue, Svelte and Solid track what `query` reads before its first `await`, and run it again when that changes. React cannot see these reads, so it keeps `deps`. In the same way, a list of `collections` that changes is a new array in React, and a function in the others.
- **No provider for one client.** The functions of `createSyncClientVue` and the others already know their client. Only a client per scope needs a provider. React still exports a provider for one client, for apps that exist, but its hooks work without it.
- **Results in the framework's own shape.** Vue returns refs. Svelte and Solid return objects with getters, because a plain value would not update.
- **One major version of each.** Vue 3.5, Svelte 5 with runes and Solid 2. Solid 2 changed effects and contexts, so one package cannot serve Solid 1 as well.
- **Svelte ships its components as source**, as Svelte libraries do, built with `svelte-package`. The others are bundled like the rest of the repository.

**Consequences.**

- `/bindings` is for these packages. Its API can change in any release of the core, so apps should not import it.
- A change to the shared rules needs the tests of all four packages.
- A read after an `await` in `query` is not tracked, which the guide says.
