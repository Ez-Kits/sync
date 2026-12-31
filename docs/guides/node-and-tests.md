---
title: Use it in Node.js and tests
description: Run without a worker, in scripts and unit tests.
buildsOn: [getting-started/quick-start]
---

In the browser, the database runs in a worker shared by all tabs. In Node.js scripts, unit tests or any other app with a single context, you can skip the worker and run the engine **in the current context** with `createLocalDBStorage`. Everything else (DB adapter, sync client, sync adapter) stays the same.

## `createLocalDBStorage`

```ts
import { createLocalDBStorage } from "@ez-kits/sync-client-core";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import { migrate } from "./db/migrations";

const dbStorage = createLocalDBStorage({
  dialect: "sqlite", // must match the engine
  key: "my-script",
  open: async () => {
    const engine = await openSqlJsEngine(); // in memory; no wasmUrl needed in Node
    await migrate(engine);
    return engine;
  },
});
```

- `open` runs once, right away. This context is always the **leader**.
- The `/worker` entry points (`openSqlJsEngine`, `openSqliteWasmEngine`, `openWaSqliteEngine`, `openPGliteEngine`) are plain functions; they work outside a worker too. wa-sqlite's builds target browsers: in Node, pass `loadModule` and give the module its `.wasm` file as `wasmBinary`.
- Transactions are still serialized and still rolled back after `transactionTimeoutMs` (10 seconds) of inactivity.

With PGlite (Postgres):

```ts
import { openPGliteEngine } from "@ez-kits/sync-client-storage-pglite/worker";

const dbStorage = createLocalDBStorage({
  dialect: "postgres",
  open: () => openPGliteEngine(), // in memory; pass { dataDir: "./data" } to keep it on disk
});
```

## Keep the data in a file

In a script or a server, use `@ez-kits/sync-client-storage-better-sqlite3`. It keeps the database in a normal SQLite file and calls `createLocalDBStorage` for you:

```ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createBetterSqlite3DBStorage } from "@ez-kits/sync-client-storage-better-sqlite3";
import { migrate } from "./db/migrations";
import { todosCollection } from "./db/collections";

const dbStorage = createBetterSqlite3DBStorage({ filename: "./app.db", migrate });
const collections = [todosCollection];
const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections });
export const client = createSyncClient({ collections, dbAdapter });
```

Open the file from one process at a time. For the windows of an Electron app, use the [Electron package](electron.md) instead, which shares one database between them. Every option is in the [API reference](../api/storage-better-sqlite3.md).

## A unit test

A test for code that uses the sync client, with an in-memory database and no backend:

```ts file=src/todos.test.ts
import { afterEach, expect, test } from "vitest";
import { createLocalDBStorage, createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import { todos } from "./db/schema";
import { migrate } from "./db/migrations";

const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

function createTestClient() {
  const dbStorage = createLocalDBStorage({
    dialect: "sqlite",
    key: crypto.randomUUID(), // a unique key per test: clients with the same key talk to each other
    open: async () => {
      const engine = await openSqlJsEngine();
      await migrate(engine);
      return engine;
    },
  });
  const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });
  return createSyncClient({ collections: [todosCollection], dbAdapter });
}

let client: ReturnType<typeof createTestClient>;
afterEach(() => client.dispose());

test("inserts a todo", async () => {
  client = createTestClient();
  await client.collections.todos.insert({ id: "1", title: "Test", completed: false, updatedAt: 1 });
  expect(await client.collections.todos.getMany()).toHaveLength(1);
});
```

Tips:

- **Use a unique `key` per client** in tests. Clients in one process with the same key share change notifications through `BroadcastChannel`.
- **Always `dispose()`** the client at the end of a test, so the engine closes.
- To test sync, pass a fake `syncAdapter`. A minimal one is in [Custom sync adapter](../backends/custom.md#a-fake-adapter-for-tests).
- sql.js loads its `.wasm` file from `node_modules` by itself in Node. In a jsdom or browser-like test environment, pass `wasmUrl` (a file path) or a preloaded module through `sqlJs`.

## Running in a worker without multi-tab coordination

`createWorkerDBStorage` (and the `create...Storage` helpers built on it) needs **Web Locks** and **BroadcastChannel**. Where they are missing, its `ready` promise rejects with `CoordinationUnavailableError` instead of running without coordination. Use `createLocalDBStorage` there.
