# Rust core proof of concept

One Rust sync core, used by three clients that sync through one server:

| Client                                        | Runs the core as                  | Local database            |
| --------------------------------------------- | --------------------------------- | ------------------------- |
| Native app (`crates/ezsync/examples/todo.rs`) | a Rust crate                      | SQLite through `rusqlite` |
| Browser app on SQLite (`poc/client/todo.ts`)  | WebAssembly behind a typed TS API | sql.js                    |
| Browser app on Postgres (same file)           | WebAssembly behind a typed TS API | PGlite                    |

The browser clients run in Node so the demo can script them, but the code path (the WASM module, the typed wrapper, sql.js or PGlite) is the one a browser runs.

## Run it

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.100
cd poc && npm install
./demo.sh            # builds everything, starts the server, runs the scenario
cargo test           # core and native tests (two devices, echoes, schema compatibility)
npm run typecheck    # the TS API's compile-time checks (client/types.check.ts)
```

## What it shows

- **One core, both platforms.** `crates/ezsync-core` holds the outbox, push, pull with checkpoints, revisions and conflict handling. It does no I/O: storage, transport, clock and ids come from the host through traits (`Executor`, `Transport`, `Host`, `Resolver`).
- **Both SQL dialects, written by hand.** The same core drives sql.js and PGlite (`crates/ezsync-core/src/sql.rs`).
- **Today's tables.** The core creates the same `ez_sync_*` tables at schema version 6 as the Drizzle and TypeORM adapters, and stores the client id where `client-core` does.
- **Writes are atomic with the outbox (ADR-3).** A row and its outbox event commit in one transaction.
- **Pulls commit with their checkpoint (ADR-11).**
- **Revisions and conflicts (ADR-20).** Pushes are numbered from the stored revision. Stale changes and the device's own echoes are dropped. When a conflict goes the local side's way, the remote row is applied first and the pending writes are replayed over it, so the other device's fields are kept.
- **A type-safe TS API.** The types are hand-written in `poc/client/ezsync.ts`; `client/types.check.ts` shows wrong columns, wrong value types, wrong key types and unknown collections all failing to compile.
- **The Durable Object protocol.** `crates/ezsync-protocol` mirrors `packages/sync-durable-object/src/protocol.ts`, and `poc/server.mjs` applies the Durable Object's revision rules to those messages.

## Measured size

| Artifact                                                | Raw    | Gzipped |
| ------------------------------------------------------- | ------ | ------- |
| `ezsync_wasm_bg.wasm` (release, `opt-level = "z"`, LTO) | 249 KB | 101 KB  |
| after `wasm-opt -Oz`                                    | 233 KB | 100 KB  |
| `ezsync_wasm.js` glue                                   | 27 KB  | 5.6 KB  |

That is under the 120 KB ceiling but larger than we want. Nothing has been trimmed yet. The likely big items are `serde_json` (parsing and float formatting), `format!`-built SQL and the serde derives. Phase 1 adds a size check in CI and works through those.

## Not in the proof of concept

- Parking refused writes (ADR-10), and backoff and retries. A refused event stops the sync with an error.
- The skipped-remote-event table (ADR-12/13). An echo that arrives before its acknowledgement is dropped, and a conflict on the next push covers the rare real conflict hidden behind it. The demo's conflict step goes through exactly that path.
- Live queries, the change bus, multi-tab leader election, and the Drizzle and TypeORM adapters on top of the core.
- The WebSocket transport. Pulls and pushes go over HTTP with the same message bodies.
- Composite primary keys, preview and count messages, pause and resume for mobile.
- The `#[derive(Collection)]` macro. The native example implements the trait by hand.
