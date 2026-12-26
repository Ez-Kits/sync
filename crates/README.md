# Rust crates

EzSync's sync engine, rewritten in Rust so one implementation serves the browser (compiled to WebAssembly, behind the unchanged `@ez-kits/sync-client-core` API) and native apps (the `ezsync` crate). The design is in the architecture plan; `architecture.md` at the repo root holds the rules the engine implements.

| Crate                 | Role                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `ezsync-core`         | The engine: every sync rule and the `ez_sync_*` tables, with no I/O of its own. `no_std` + `alloc`, so it compiles to small WebAssembly       |
| `ezsync-protocol`     | The Durable Object wire messages, matching `packages/sync-durable-object/src/protocol.ts`                                                     |
| `ezsync-wasm`         | wasm-bindgen glue, wrapped by `@ez-kits/sync-client-core`                                                                                     |
| `ezsync`              | The native crate: a client over SQLite (rusqlite) with typed collections, a change stream, pause and resume, and the Durable Object transport |
| `ezsync-macros`       | `#[derive(Collection)]`, re-exported by `ezsync`                                                                                              |
| `ezsync-conformance`  | Scenario files both the TypeScript and the Rust core must pass, and their Rust model                                                          |
| `tauri-plugin-ezsync` | Native SQLite for Tauri apps, used by `@ez-kits/sync-client-storage-tauri`. A workspace of its own: it needs a webview to build               |

## Core modules

| Module          | What it holds                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `value`, `json` | Rows and event data as JSON values with JavaScript number semantics, written exactly as `JSON.stringify` writes them        |
| `key`           | Primary keys (single and composite), record ids and their errors, matching the TypeScript client's messages                 |
| `event`         | Change events: create, update and delete, with their revision and outbox id                                                 |
| `reconcile`     | ADR-12, 13 and 20 as pure decisions: stale, echo or conflict, the conflict plan, replaying local writes, revision numbering |
| `push`          | Parked writes (ADR-10): holding a record behind its parked write, retry backoff, probe rotation, batch halving              |
| `pull_state`    | Each collection's pull state, as `SyncClient.pullState` reports it                                                          |
| `pending`       | The pending write counts of `getPendingWrites`                                                                              |
| `policy`        | The built-in conflict policies for native apps                                                                              |
| `host`          | What the engine needs from its host: the SQL dialect and an executor for the `ez_sync_*` statements                         |
| `store`         | The `ez_sync_*` tables in SQLite and Postgres: outbox, applied events, checkpoints, skipped events, revisions               |
| `engine`        | The sync engine: serialized and retried pushes, parked writes, checkpointed pull transactions, reconnecting streams         |

## Conformance suite

`ezsync-conformance/scenarios/*.json` describe sync behaviour as steps and expected state: local writes, pulled batches, pushes against a scripted server, parking, revisions and conflicts. The format is documented on the types in `ezsync-conformance/src/lib.rs`.

- The TypeScript core runs every scenario in `packages/client-core/tests/conformance.test.ts`, once per adapter scope (client-level and collection-level adapter).
- The Rust core runs every scenario in `ezsync-core/tests/conformance.rs`, in both scopes, on SQLite. `ezsync-core/tests/engine.rs` covers what the scenarios do not reach: stream failures, retries, leadership loss and a sweep that fails every host call of a workflow in turn.

- The native client runs every scenario in `ezsync/tests/conformance.rs`, through its own SQLite database, local writes and resolver.
- The WASM engine runs every scenario on sql.js and PGlite in `ezsync-wasm/tests/conformance.test.ts`, through the host object documented at the top of `ezsync-wasm/src/lib.rs`. `ezsync-wasm/tests/engine.test.ts` checks transactions across the boundary (rollbacks, a transaction that cannot open, pushes acknowledged while batches commit) and times a 10k-change pull.

Change a scenario only when the behaviour is meant to change, in the same PR as the change.

## Checks

```bash
cargo fmt --all
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo llvm-cov -p ezsync-core --fail-under-lines 100 --fail-under-functions 100 --fail-under-regions 100
./scripts/wasm-size.sh   # needs wasm32-unknown-unknown, wasm-bindgen-cli 0.2.100 and wasm-opt
(cd crates/ezsync-wasm && vp test)   # after wasm-size.sh, which builds target/wasm-size
```

After a change to `tauri-plugin-ezsync`, run the first three in its folder. On Linux it needs [Tauri's packages](https://v2.tauri.app/start/prerequisites/#linux). Its end-to-end test opens real windows: `vp run test:e2e` in `packages/client-storage-tauri`.

CI runs all of them on every pull request and fails when the gzipped WASM core passes 120 KB; it warns past the 80 KB target.
