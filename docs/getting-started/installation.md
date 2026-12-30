---
title: Installation
description: Pick the packages you need and install them.
---

You install Ez Sync as a few small packages. A typical app needs **four**: the core, one DB adapter, one storage engine and (optionally) one sync adapter.

## Requirements

- A modern browser with **Web Workers**, **Web Locks** and **BroadcastChannel** (every current Chrome, Edge, Firefox and Safari).
- A bundler that can load a worker from a module, such as Vite (`new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })`).
- WebAssembly: the sync engine ships as a `.wasm` file the bundler copies like any `new URL(..., import.meta.url)` asset. With a Content Security Policy, allow `'wasm-unsafe-eval'` in `script-src`. See [Upgrading to 0.5](../guides/upgrading.md#bundling-the-engine).
- TypeScript is recommended. All packages are ESM only.
- For Node.js scripts and tests: Node 24 or newer. See [Node.js and tests](../guides/node-and-tests.md).

## Step 1: pick one package from each row

| You need...                       | Pick one                                                                                                                                                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The core (always)                 | `@ez-kits/sync-client-core`                                                                                                                                                                                                                                                    |
| An ORM bridge (a **DB adapter**)  | `@ez-kits/sync-client-drizzle-adapter` + `drizzle-orm` **or** `@ez-kits/sync-client-typeorm-adapter` + `typeorm`                                                                                                                                                               |
| A database (a **storage engine**) | `@ez-kits/sync-client-storage-sqljs` + `sql.js` **or** `@ez-kits/sync-client-storage-sqlite-wasm` + `@sqlite.org/sqlite-wasm` **or** `@ez-kits/sync-client-storage-wa-sqlite` + `@journeyapps/wa-sqlite` **or** `@ez-kits/sync-client-storage-pglite` + `@electric-sql/pglite` |
| A backend (a **sync adapter**)    | `@ez-kits/sync-client-firebase` + `firebase`, **or** `@ez-kits/sync-durable-object` (your own [Cloudflare server](../backends/durable-objects.md)), or [your own](../backends/custom.md), or none for local-only                                                   |
| Optional extras                   | `@ez-kits/sync-client-react` (React hooks), `@ez-kits/sync-client-conflict-resolution` (conflict policies)                                                                                                                                                                     |

Not sure? Use the **recommended starter stack**. It is what the quick start uses:

- **Drizzle** (fully typed queries, no decorators),
- **sql.js** (smallest setup, works everywhere),
- **Firestore** (if you want a hosted backend),
- **React** bindings (if your app uses React).

In Node.js, the storage engine is `@ez-kits/sync-client-storage-better-sqlite3` + `better-sqlite3`. See [Node.js and tests](../guides/node-and-tests.md#keep-the-data-in-a-file). An Electron app adds `@ez-kits/sync-client-storage-electron`, which shares that database between its windows. See [Electron](../guides/electron.md). In a Tauri app, use `@ez-kits/sync-client-storage-tauri` with the `tauri-plugin-ezsync` crate. See [Tauri](../guides/tauri.md).

Mobile apps use a library of their own instead of these packages: Swift on [iOS](../guides/ios.md), Kotlin on [Android](../guides/android.md), and `@ez-kits/sync-client-react-native` in [React Native](../guides/react-native.md).

The SQL dialect must match: sql.js, SQLite WASM and wa-sqlite speak **SQLite**; PGlite speaks **Postgres**. Both ORM adapters support both dialects. See [Choose a storage engine](../guides/storage-engines.md) for the trade-offs.

## Step 2: install

The recommended starter stack:

```bash
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-sqljs sql.js \
  @ez-kits/sync-client-react \
  @ez-kits/sync-client-firebase firebase
```

With pnpm or Yarn, replace `npm install` with `pnpm add` or `yarn add`.

Add the sql.js types for TypeScript:

```bash
npm install -D @types/sql.js
```

### Version notes

| Peer dependency           | Version Ez Sync is built and tested against                                |
| ------------------------- | ------------------------------------------------------------------------- |
| `drizzle-orm`             | `1.0.0-rc.5` (the 1.0 line with `defineRelations`; 0.x is not supported)  |
| `typeorm`                 | `^0.3.28`                                                                 |
| `sql.js`                  | `^1.14.1`                                                                 |
| `@sqlite.org/sqlite-wasm` | `3.54.1-build1`                                                           |
| `@journeyapps/wa-sqlite`  | `^2.0.10`                                                                 |
| `better-sqlite3`          | `^13.2.0`                                                                 |
| `@electric-sql/pglite`    | `^0.3.16`                                                                 |
| `firebase`                | `^12.12.1`                                                                |
| `drizzle-kit`             | `1.0.0-rc.5` (with `@ez-kits/sync-durable-object`, same as `drizzle-orm`) |
| `react`                   | `^19.2`                                                                   |

### Extra setup for TypeORM

TypeORM uses decorators. Install `reflect-metadata`, import it once before your entities, and enable decorators in `tsconfig.json`:

```bash
npm install @ez-kits/sync-client-typeorm-adapter typeorm reflect-metadata
```

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```

## Step 3: check your bundler

The storage engine runs in a **Web Worker** that you create. With Vite this works out of the box. A few engines need one extra line of configuration; it is listed on each engine's page in [Choose a storage engine](../guides/storage-engines.md).

## Next step

Go to the [Quick start](quick-start.md) and build your first app.
