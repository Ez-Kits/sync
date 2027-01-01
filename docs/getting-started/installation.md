---
title: Installation
description: "Install the web client: one command for most apps, and the other choices."
---

This page is for the web client. For a phone app, go to [iOS](../ios/quick-start.md), [Android](../android/quick-start.md) or [React Native](../react-native/quick-start.md). [Electron](../guides/electron.md) and [Tauri](../guides/tauri.md) have their own first page too.

## Install the recommended packages

Start with these. The quick starts use them, and you can replace each part later:

```bash
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-sqljs sql.js
npm install -D @types/sql.js
```

That is the sync client, the Drizzle ORM and the sql.js database. It works fully offline.

Add the package for your framework:

```bash framework=react
npm install @ez-kits/sync-client-react
```

```bash framework=vue
npm install @ez-kits/sync-client-vue
```

```bash framework=svelte
npm install @ez-kits/sync-client-svelte
```

```bash framework=solid
npm install @ez-kits/sync-client-solid
```

To sync with Firebase, add its adapter:

```bash
npm install @ez-kits/sync-client-firebase firebase
```

With pnpm or Yarn, replace `npm install` with `pnpm add` or `yarn add`.

Now follow the [quick start with components](quick-start-components.md), or the one in [TypeScript](quick-start.md) without a framework. For Angular, Lit and others, follow the TypeScript one and then [connect it to your framework](../guides/other-frameworks.md). The rest of this page is for later.

## What you need

- A modern browser with Web Workers, Web Locks and BroadcastChannel. Every current Chrome, Edge, Firefox and Safari has them.
- A bundler that can load a worker from a module, such as Vite. Some engines need one extra line, which is on [their page](../guides/storage-engines.md).
- With a Content Security Policy, allow `'wasm-unsafe-eval'` in `script-src`. The sync engine is a WebAssembly file. See [Bundling the engine](../guides/upgrading.md#bundling-the-engine).
- For Node.js scripts and tests, Node 24 or newer.

All packages are ESM only, and have their TypeScript types inside.

## The other choices

An app has the core, one ORM, one database, and usually one backend.

**ORM.** Both work with SQLite and Postgres.

| ORM | Packages | Good for |
| --- | --- | --- |
| Drizzle | `@ez-kits/sync-client-drizzle-adapter` `drizzle-orm` | Most apps. Fully typed queries, no decorators. |
| TypeORM | `@ez-kits/sync-client-typeorm-adapter` `typeorm` | Apps that have TypeORM entities already. |

**Database.** [Choose a storage engine](../guides/storage-engines.md) compares them.

| Database | Packages | Good for |
| --- | --- | --- |
| sql.js | `@ez-kits/sync-client-storage-sqljs` `sql.js` | The first version, and small data. |
| SQLite WASM | `@ez-kits/sync-client-storage-sqlite-wasm` `@sqlite.org/sqlite-wasm` | Most apps in production. |
| wa-sqlite | `@ez-kits/sync-client-storage-wa-sqlite` `@journeyapps/wa-sqlite` | Browsers without OPFS. |
| PGlite | `@ez-kits/sync-client-storage-pglite` `@electric-sql/pglite` | Postgres in the browser. |
| better-sqlite3 | `@ez-kits/sync-client-storage-better-sqlite3` `better-sqlite3` | [Node.js](../guides/node-and-tests.md#keep-the-data-in-a-file). |
| Electron | `@ez-kits/sync-client-storage-electron` | [Electron](../guides/electron.md) windows that share a file. |
| Tauri | `@ez-kits/sync-client-storage-tauri` | [Tauri](../guides/tauri.md), with the `tauri-plugin-ezsync` crate. |

**Backend.** [Choose a backend](../backends/overview.md) compares them.

| Backend | Packages | Good for |
| --- | --- | --- |
| Firebase | `@ez-kits/sync-client-firebase` `firebase` | A hosted backend with no server code. |
| Cloudflare | `@ez-kits/sync-durable-object` | Your own server code, and phones too. |
| Your own | None | The server that you have. |
| None | None | An app that stays on one device. |

**Extras.**

| Extra | Package | Good for |
| --- | --- | --- |
| React | `@ez-kits/sync-client-react` | [React 19 components](../guides/components.md). |
| Vue | `@ez-kits/sync-client-vue` | [Vue 3.5 components](../guides/components.md). |
| Svelte | `@ez-kits/sync-client-svelte` | [Svelte 5 components](../guides/components.md). |
| Solid | `@ez-kits/sync-client-solid` | [Solid 2 components](../guides/components.md). |
| Conflict policies | `@ez-kits/sync-client-conflict-resolution` | [Last write wins, merged fields](../guides/conflict-resolution.md) and others. |

## Versions

Ez Sync is built and tested with these:

| Package | Version | Note |
| --- | --- | --- |
| `drizzle-orm` | `1.0.0-rc.5` | Version 0.x does not work. |
| `drizzle-kit` | `1.0.0-rc.5` | The same as `drizzle-orm`. For Durable Objects. |
| `typeorm` | `^0.3.28` | |
| `sql.js` | `^1.14.1` | |
| `@sqlite.org/sqlite-wasm` | `3.54.1-build1` | |
| `@journeyapps/wa-sqlite` | `^2.0.10` | |
| `better-sqlite3` | `^13.2.0` | |
| `@electric-sql/pglite` | `^0.3.16` | |
| `firebase` | `^12.12.1` | |
| `react` | `^19.2` | |
| `vue` | `^3.5` | |
| `svelte` | `^5.46.4` | Components with runes. |
| `solid-js` | `^2.0` | Version 1 does not work. |

## Set up TypeORM

TypeORM uses decorators. Install `reflect-metadata` too, and import it once before your entities:

```bash
npm install @ez-kits/sync-client-typeorm-adapter typeorm reflect-metadata
```

Turn decorators on in `tsconfig.json`:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```

The [TypeORM adapter](../api/typeorm-adapter.md) page shows an entity and its collection.
