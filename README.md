# Ez Sync

Ez Sync is a modular, local-first sync engine for the web, Electron, Tauri, iOS, Android and React Native. Your app reads and writes data on the device, so it works offline and responds instantly. Ez Sync records every local change, pushes it to your backend when it can, and pulls remote changes back in, across every open tab.

New here? [Choose your platform](https://ez-kits.org/sync/web/react/getting-started/platforms), and follow its quick start.

On the web, you pick each piece separately: the local database engine, the ORM you query it with, and the backend you sync to. The core depends on none of them.

## Why Ez Sync

- **Local-first.** Collections live in SQLite (sql.js, the official SQLite WASM build or wa-sqlite) or Postgres (PGlite), persisted in the browser. Reads and live queries never wait for the network.
- **Writes are never lost.** Each local write commits together with its outbox entry in one transaction. Nothing leaves the outbox until the backend has accepted it, or until your app explicitly discards a write the backend rejected.
- **Many tabs, one database.** Tabs elect a leader that holds the database and runs sync; the other tabs forward their queries to it. Live queries refresh in every tab.
- **Resumable pulls.** Pull checkpoints are stored in the same database as the rows and saved in the same transaction, so a failed or interrupted pull resumes without skipping changes.
- **Explicit conflict handling.** When a remote change meets a record with unpushed local writes, a resolver you choose decides the outcome, and the outbox is updated to match.
- **Rejected writes don't block sync.** A write the backend rejects (for example under security rules) is set aside and retried later, while every other write keeps syncing.

## How it fits together

```
your app ── collections, live queries
   │
sync client ─────────────► sync adapter ──► your backend (Firestore, Realtime Database, Durable Objects, ...)
   │
DB adapter (Drizzle, TypeORM)
   │
DB storage ── leader election across tabs
   │
engine (sql.js, SQLite WASM, wa-sqlite, PGlite)
```

```ts
const dbStorage = createSqlJsDBStorage({ key: "todos", worker: () => new Worker(workerUrl) });
const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections });
const client = createSyncClient({ collections, dbAdapter, syncAdapter });

client.startSync();
```

## Packages

| Package                                       | Role                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| `@ez-kits/sync-client-core`                   | Sync client runtime and the contracts every other package implements      |
| `@ez-kits/sync-client-drizzle-adapter`        | DB adapter for Drizzle ORM (SQLite and Postgres entry points)             |
| `@ez-kits/sync-client-typeorm-adapter`        | DB adapter for TypeORM (SQLite and Postgres entry points)                 |
| `@ez-kits/sync-client-react`                  | React bindings: provider, `useSyncClient`, `useLiveQuery`                 |
| `@ez-kits/sync-client-vue`                    | Vue 3.5 bindings: `useLiveQuery` and others, as refs                      |
| `@ez-kits/sync-client-svelte`                 | Svelte 5 bindings: `useLiveQuery` and others, with runes                  |
| `@ez-kits/sync-client-solid`                  | Solid 2 bindings: `useLiveQuery` and others, with signals                 |
| `@ez-kits/sync-client-storage-sqljs`          | SQLite (sql.js) in a worker, snapshotted to IndexedDB                     |
| `@ez-kits/sync-client-storage-sqlite-wasm`    | Official SQLite WASM in a worker, persisted to OPFS (no COOP/COEP needed) |
| `@ez-kits/sync-client-storage-wa-sqlite`      | wa-sqlite in a worker, persisted to OPFS or IndexedDB, your choice        |
| `@ez-kits/sync-client-storage-pglite`         | Postgres (PGlite) in a worker, persisted to IndexedDB                     |
| `@ez-kits/sync-client-storage-better-sqlite3` | Native SQLite file (better-sqlite3) for Node.js and Electron              |
| `@ez-kits/sync-client-storage-electron`       | One native database shared by the windows of an Electron app              |
| `@ez-kits/sync-client-storage-tauri`          | Native SQLite file for Tauri apps, with the `tauri-plugin-ezsync` crate   |
| `@ez-kits/sync-client-firebase`               | Sync adapters for Cloud Firestore and the Firebase Realtime Database      |
| `@ez-kits/sync-durable-object`                | Your own sync server on Cloudflare Durable Objects, and its adapter       |
| `@ez-kits/sync-client-conflict-resolution`    | Ready-made conflict policies: last write wins, field merge, and others    |

Mobile apps use one library with the same engine:

| Library                             | For                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| `EzSync` (Swift package)            | [iOS](https://ez-kits.org/sync/ios/quick-start) apps in Swift                   |
| `org.ez-kits:ezsync-android`        | [Android](https://ez-kits.org/sync/android/quick-start) apps in Kotlin          |
| `@ez-kits/sync-client-react-native` | [React Native](https://ez-kits.org/sync/react-native/quick-start) and Expo apps |

A typical web app installs the core, one DB adapter, one storage engine and one sync adapter. Your app configures authentication and security rules for its backend; Ez Sync does not manage them.

## Learn more

- [Documentation](https://ez-kits.org/sync): a quick start for each platform, guides, the API reference of every package, and how to write your own DB storage, DB adapter or sync adapter.
- [Architecture decisions](https://github.com/Ez-Kits/sync/blob/main/architecture.md): why Ez Sync works the way it does, and its guarantees and trade-offs.
- [Examples](https://github.com/Ez-Kits/sync/tree/main/examples): one small app per package, plus complete todo apps with React and Firestore.

## Status

Ez Sync is approaching a stable API but is not there yet; expect breaking changes between releases.

## Development

This repository uses [Vite+](https://viteplus.dev) (`vp`) with pnpm workspaces.

```bash
vp install         # dependencies, Rust tools, the WASM core and every package
vp check           # format, lint and type check
vp test            # run the tests
vp run build -r    # build every package
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. The [development flow](contributing/development-flow.md) covers setup, the Rust toolchain and the checks; the [release flow](contributing/release-flow.md) covers how merged changes ship.

## License

[MIT](https://github.com/Ez-Kits/sync/blob/main/LICENSE)
