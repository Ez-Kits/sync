---
title: "Quick start: TypeScript"
description: Build a todo list that works offline, then turn on sync. No framework needed.
---

In this guide you build a small todo list that:

1. saves todos in a SQLite database inside the browser, so it survives a reload and works offline,
2. updates live in every open tab,
3. then syncs with Cloud Firestore.

It uses plain TypeScript. For React, Vue, Svelte or Solid, follow the [quick start with components](quick-start-components.md) instead, which has all the same steps.

> [!TIP]
> **See the result first.** Try the [live demo](https://ez-kits.org/demos/sync/react/getting-started/quick-start), or copy the finished project and run it:
>
> ```bash
> npx giget@latest gh:Ez-Kits/sync/examples/quick-start my-todos
> cd my-todos && npm install && npm run dev
> ```

## Start a project

Create a [Vite](https://vite.dev) project and install the packages:

```bash
npm create vite@latest my-todos -- --template vanilla-ts
cd my-todos
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-sqljs sql.js
npm install -D @types/sql.js
```

These are the core, the Drizzle adapter and the sql.js database. [Installation](installation.md) lists the other choices.

You will create these files:

```text
index.html              Step 6: the page
src/db/schema.ts        Step 1: your table, in Drizzle
src/db/migrations.ts    Step 2: CREATE TABLE for your table
src/db/worker.ts        Step 3: the worker that runs the database
src/db/storage.ts       Step 4: the DB storage the page uses
src/sync.ts             Step 5: collections, DB adapter, sync client
src/main.ts             Step 6: use it
```

## Step 1: describe your table

A **collection** is backed by one table. Describe it with Drizzle, as you normally would:

```ts file=src/db/schema.ts
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const todos = sqliteTable("todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  completed: integer({ mode: "boolean" }).notNull().default(false),
  updatedAt: integer().notNull(),
});

export type Todo = typeof todos.$inferSelect;
```

> [!TIP]
> **Use string ids** such as `crypto.randomUUID()`. Records are created on many devices at once, so an auto-increment number would collide.

## Step 2: create the table

Ez Sync creates its own internal tables, but **not yours**. Write a small migration that creates your table if it is missing:

```ts file=src/db/migrations.ts
import type { DBExecutor } from "@ez-kits/sync-client-core";

export async function migrate(db: DBExecutor): Promise<void> {
  await db.exec({
    sql: `CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL
    )`,
    params: [],
    method: "run",
  });
}
```

Keep this SQL in step with `schema.ts`. Once users have the app, a new column needs a migration of its own. See [Create your tables](../guides/database-schema.md).

## Step 3: the database worker

The database runs inside a **Web Worker**, so heavy queries never freeze your page. Every tab starts this worker; the workers agree on one **leader** that actually opens the database, and the others forward their queries to it. You do not need to manage this. Call `startDBStorageWorker` once:

```ts file=src/db/worker.ts
import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  destroySqlJsDatabase,
  openSqlJsEngine,
  type SqlJsEngineOptions,
} from "@ez-kits/sync-client-storage-sqljs/worker";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { migrate } from "./migrations";

startDBStorageWorker<SqlJsEngineOptions>({
  // Runs only in the leader's worker.
  open: async (options) => {
    const engine = await openSqlJsEngine({ ...options, wasmUrl });
    await migrate(engine);
    return engine;
  },
  // Lets `client.destroy()` delete the database, e.g. on sign-out.
  destroy: destroySqlJsDatabase,
});
```

`?url` is Vite's way of getting the URL of the `.wasm` file that sql.js needs.

## Step 4: the DB storage

On the page, create the **DB storage**. It starts the worker from Step 3 and gives you one object to run queries on:

```ts file=src/db/storage.ts
import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";

export const dbStorage = createSqlJsDBStorage({
  // Every tab that uses the same key shares the same database.
  key: "my-todos",
  // Where sql.js saves the database between visits. Leave it out for an in-memory database.
  engineOptions: { indexedDBName: "my-todos-db" },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
```

## Step 5: collections, DB adapter and sync client

Now connect the pieces:

```ts file=src/sync.ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { dbStorage } from "./db/storage";
import { todos } from "./db/schema";

// 1. A collection: a name, and the table behind it. The primary key is found automatically.
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

// 2. The DB adapter: Drizzle running on the DB storage.
const dbAdapter = createDrizzleSqliteDBAdapter({
  dbStorage,
  collections: [todosCollection],
});

// 3. The sync client: what your app talks to.
export const client = createSyncClient({
  collections: [todosCollection], // the same collections as the adapter
  dbAdapter,
});
```

There is no backend yet. That is fine: the app already works fully offline. You add sync in Step 7.

## Step 6: use it

Replace the `index.html` of the template:

```html file=index.html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Todos</title>
  </head>
  <body>
    <form id="add">
      <input name="title" aria-label="New todo" placeholder="New todo" required />
      <button>Add</button>
    </form>
    <ul id="todos"></ul>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

Then replace `src/main.ts`. You write through `client.collections.todos`, and read with a **live query**, which runs again whenever the data changes, in this tab or any other:

```ts file=src/main.ts
import { type Todo, todos } from "./db/schema";
import { client } from "./sync";

const list = document.querySelector("#todos")!;
const form = document.querySelector<HTMLFormElement>("#add")!;

// Show the list, and keep it up to date.
client.liveQuery({
  collections: ["todos"], // run again when these change
  query: (db) => db.select().from(todos).orderBy(todos.title),
  onData: (rows) => list.replaceChildren(...rows.map(toItem)),
  onError: (error) => console.error("Could not read the todos", error),
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = String(new FormData(form).get("title"));
  form.reset();
  await client.collections.todos.insert({
    id: crypto.randomUUID(),
    title,
    completed: false,
    updatedAt: Date.now(),
  });
});

function toItem(todo: Todo) {
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = todo.completed;
  checkbox.addEventListener("change", () =>
    // Only the fields you pass change.
    client.collections.todos.update({
      id: todo.id,
      completed: checkbox.checked,
      updatedAt: Date.now(),
    }),
  );

  const remove = document.createElement("button");
  remove.textContent = "Delete";
  remove.addEventListener("click", () => client.collections.todos.delete(todo.id));

  const label = document.createElement("label");
  label.append(checkbox, todo.title); // as text, so a title cannot add HTML
  const item = document.createElement("li");
  item.append(label, " ", remove);
  return item;
}
```

Run `npm run dev` and try this:

- Add a few todos, then **reload**. They are still there.
- Open the app in a **second tab** and add a todo there. The first tab updates by itself.

> [!WARNING]
> Always write through `client.collections`. If you write with Drizzle directly (`dbAdapter.db.insert(...)`), Ez Sync does not see the change and never syncs it. Reading with Drizzle is fine.

## Step 7: sync with Firestore

1. Install the adapter: `npm install @ez-kits/sync-client-firebase firebase`.
2. Create a Firebase project and a Firestore database in the [Firebase console](https://console.firebase.google.com). For this tutorial, start Firestore in **test mode** (open rules).
3. Copy your web app config from **Project settings**, then **Your apps**.
4. Create the **sync adapter** and pass it to the client:

```ts file=src/sync.ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { dbStorage } from "./db/storage";
import { todos } from "./db/schema";

const firestore = getFirestore(
  initializeApp({
    apiKey: "...",
    projectId: "...",
    appId: "...",
    // ...the rest of your Firebase config
  }),
);

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const syncAdapter = createFirestoreSyncAdapter({
  db: firestore,
  collections: [
    defineFirestoreCollectionSyncAdapterConfig({
      collectionConfig: todosCollection,
      collectionPath: "todos", // the Firestore collection
      // Which Firestore document each change goes to.
      resolveRemoteId: (event) =>
        event.type === "delete" ? String(event.id) : String(event.data.id),
      // A starting checkpoint. This simple setup watches the whole collection, so it is unused.
      createCheckpoint: () => null,
    }),
  ],
});

const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

export const client = createSyncClient({
  collections: [todosCollection],
  dbAdapter,
  syncAdapter,
});

// Start syncing. Safe to call in every tab: only the leader tab really syncs.
client.startSync();
```

Reload the app and add a todo. It appears in the Firestore console, and a todo that you change in the console changes in the app.

> [!WARNING]
> **Todos that you added before this step are not sent.** Ez Sync records a write for the server only while a sync adapter is set. A todo that you add now does sync.

If you add sync to an app that people already use, save the old rows once more in each browser:

```ts file=src/send-old-todos.ts
import { client } from "./sync";

export async function sendOldTodos() {
  if (localStorage.getItem("old-todos-sent")) return;
  await client.collections.todos.upsertMany(await client.collections.todos.getMany());
  localStorage.setItem("old-todos-sent", "yes");
}
```

Call it once when the app starts. If you plan to sync from the first version, set the sync adapter from the first version too.

Things to know now that sync is on:

- **Offline is fine.** Writes made offline wait in the outbox and are sent when the network comes back.
- **A deleted todo stays in Firestore**, marked with `deleted: true` and `deletedAt`, so that other devices hear about it. See [Cloud Firestore](../backends/firestore.md).
- **This setup reads the whole collection on every start.** For more data, [pull only what changed](../backends/firestore.md#pull-only-what-changed).
- **Test mode lets everyone in.** Write [security rules](https://firebase.google.com/docs/firestore/security/get-started) before you ship.

Prefer another backend? See [Choose a backend](../backends/overview.md).

## Next steps

- [How it works](concepts.md): the outbox, conflicts and many tabs.
- [Syncing](../guides/syncing.md): status, offline, and the first download.
- [Accounts](../guides/accounts.md): sign in, sign out, and one database for each user.
- [Resolve conflicts](../guides/conflict-resolution.md): two devices edit the same todo.
- [Handle rejected writes](../guides/rejected-writes.md): the server says no.
- A [complete app](https://github.com/Ez-Kits/sync/tree/main/examples/todo-react-drizzle-firestore) with React, Drizzle and Firestore.
