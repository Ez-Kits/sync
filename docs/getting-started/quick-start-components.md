---
title: Quick start with components
description: Build a todo list in React, Vue, Svelte or Solid that works offline, then turn on sync.
---

In this guide you build a small app that:

1. saves todos in a SQLite database inside the browser, so it survives a reload and works offline,
2. updates live in every open tab,
3. then syncs with Cloud Firestore.

Without a framework, follow the [TypeScript quick start](quick-start.md). For a phone app, see [React Native](../react-native/quick-start.md). The demo at the end of this page is what you will build.

## Start a project

Create a [Vite](https://vite.dev) project and install the packages:

```bash framework=react
npm create vite@latest my-todos -- --template react-ts
cd my-todos
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-sqljs sql.js \
  @ez-kits/sync-client-react
npm install -D @types/sql.js
```

```bash framework=vue
npm create vite@latest my-todos -- --template vue-ts
cd my-todos
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-sqljs sql.js \
  @ez-kits/sync-client-vue
npm install -D @types/sql.js
```

```bash framework=svelte
npm create vite@latest my-todos -- --template svelte-ts
cd my-todos
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-sqljs sql.js \
  @ez-kits/sync-client-svelte
npm install -D @types/sql.js
```

```bash framework=solid
npm create vite@latest my-todos -- --template solid-ts
cd my-todos
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-sqljs sql.js \
  @ez-kits/sync-client-solid
npm install -D @types/sql.js
```

These are the core, the Drizzle adapter, the sql.js database and the package for your framework. [Installation](installation.md) lists the other choices.

You will create these files:

```text framework=react
src/db/schema.ts        Step 1: your table, in Drizzle
src/db/migrations.ts    Step 2: CREATE TABLE for your table
src/db/worker.ts        Step 3: the worker that runs the database
src/db/storage.ts       Step 4: the DB storage the page uses
src/sync.ts             Step 5: collections, DB adapter, sync client
src/App.tsx             Step 6: use it
```

```text framework=vue
src/db/schema.ts        Step 1: your table, in Drizzle
src/db/migrations.ts    Step 2: CREATE TABLE for your table
src/db/worker.ts        Step 3: the worker that runs the database
src/db/storage.ts       Step 4: the DB storage the page uses
src/sync.ts             Step 5: collections, DB adapter, sync client
src/App.vue             Step 6: use it
```

```text framework=svelte
src/db/schema.ts        Step 1: your table, in Drizzle
src/db/migrations.ts    Step 2: CREATE TABLE for your table
src/db/worker.ts        Step 3: the worker that runs the database
src/db/storage.ts       Step 4: the DB storage the page uses
src/sync.ts             Step 5: collections, DB adapter, sync client
src/App.svelte          Step 6: use it
```

```text framework=solid
src/db/schema.ts        Step 1: your table, in Drizzle
src/db/migrations.ts    Step 2: CREATE TABLE for your table
src/db/worker.ts        Step 3: the worker that runs the database
src/db/storage.ts       Step 4: the DB storage the page uses
src/sync.ts             Step 5: collections, DB adapter, sync client
src/App.tsx             Step 6: use it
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

```ts framework=react file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientReact } from "@ez-kits/sync-client-react";
import { dbStorage } from "./db/storage";
import { todos } from "./db/schema";

// 1. A collection: a name, and the table behind it. The primary key is found automatically.
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

// 2. The DB adapter: Drizzle running on the DB storage.
const dbAdapter = createDrizzleSqliteDBAdapter({
  dbStorage,
  collections: [todosCollection],
});

// 3. The sync client, with the provider and the hooks that belong to it.
export const { syncClient, SyncClientProvider, useSyncClient, useLiveQuery } =
  createSyncClientReact({
    collections: [todosCollection], // the same collections as the adapter
    dbAdapter,
  });
```

```ts framework=vue file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientVue } from "@ez-kits/sync-client-vue";
import { dbStorage } from "./db/storage";
import { todos } from "./db/schema";

// 1. A collection: a name, and the table behind it. The primary key is found automatically.
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

// 2. The DB adapter: Drizzle running on the DB storage.
const dbAdapter = createDrizzleSqliteDBAdapter({
  dbStorage,
  collections: [todosCollection],
});

// 3. The sync client, with the functions that belong to it.
export const { syncClient, useSyncClient, useLiveQuery } = createSyncClientVue({
  collections: [todosCollection], // the same collections as the adapter
  dbAdapter,
});
```

```ts framework=svelte file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientSvelte } from "@ez-kits/sync-client-svelte";
import { dbStorage } from "./db/storage";
import { todos } from "./db/schema";

// 1. A collection: a name, and the table behind it. The primary key is found automatically.
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

// 2. The DB adapter: Drizzle running on the DB storage.
const dbAdapter = createDrizzleSqliteDBAdapter({
  dbStorage,
  collections: [todosCollection],
});

// 3. The sync client, with the functions that belong to it.
export const { syncClient, useSyncClient, useLiveQuery } = createSyncClientSvelte({
  collections: [todosCollection], // the same collections as the adapter
  dbAdapter,
});
```

```ts framework=solid file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientSolid } from "@ez-kits/sync-client-solid";
import { dbStorage } from "./db/storage";
import { todos } from "./db/schema";

// 1. A collection: a name, and the table behind it. The primary key is found automatically.
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

// 2. The DB adapter: Drizzle running on the DB storage.
const dbAdapter = createDrizzleSqliteDBAdapter({
  dbStorage,
  collections: [todosCollection],
});

// 3. The sync client, with the functions that belong to it.
export const { syncClient, useSyncClient, useLiveQuery } = createSyncClientSolid({
  collections: [todosCollection], // the same collections as the adapter
  dbAdapter,
});
```

There is no backend yet. That is fine: the app already works fully offline. You add sync in Step 7.

## Step 6: use it

Replace the `App` component of the template. `useLiveQuery` reads, and runs again whenever the data changes, in this tab or any other. `useSyncClient` gives you the client to write with:

```tsx framework=react file=src/App.tsx
import { type Todo, todos } from "./db/schema";
import { SyncClientProvider, useLiveQuery, useSyncClient } from "./sync";

export default function App() {
  return (
    <SyncClientProvider>
      <AddTodo />
      <TodoList />
    </SyncClientProvider>
  );
}

function AddTodo() {
  const client = useSyncClient();
  return (
    <form
      action={async (form) => {
        await client.collections.todos.insert({
          id: crypto.randomUUID(),
          title: String(form.get("title")),
          completed: false,
          updatedAt: Date.now(),
        });
      }}
    >
      <input name="title" aria-label="New todo" placeholder="New todo" required />
      <button>Add</button>
    </form>
  );
}

function TodoList() {
  const { data, error } = useLiveQuery({
    collections: ["todos"], // run again when these change
    query: (db) => db.select().from(todos).orderBy(todos.title),
  });

  if (!data) return error ? <p>Could not read the todos: {error.message}</p> : <p>Loading</p>;
  return (
    <ul>
      {data.map((todo) => (
        <TodoItem key={todo.id} todo={todo} />
      ))}
    </ul>
  );
}

function TodoItem({ todo }: { todo: Todo }) {
  const { todos } = useSyncClient().collections;
  return (
    <li>
      <label>
        <input
          type="checkbox"
          checked={todo.completed}
          // Only the fields you pass change.
          onChange={(event) =>
            todos.update({ id: todo.id, completed: event.target.checked, updatedAt: Date.now() })
          }
        />
        {todo.title}
      </label>{" "}
      <button onClick={() => todos.delete(todo.id)}>Delete</button>
    </li>
  );
}
```

```vue framework=vue file=src/App.vue
<script setup lang="ts">
import { type Todo, todos } from "./db/schema";
import { useLiveQuery, useSyncClient } from "./sync";

const { todos: collection } = useSyncClient().collections;

const { data, error } = useLiveQuery({
  collections: ["todos"], // run again when these change
  query: (db) => db.select().from(todos).orderBy(todos.title),
});

async function add(event: Event) {
  const form = event.target as HTMLFormElement;
  const title = String(new FormData(form).get("title"));
  form.reset();
  await collection.insert({
    id: crypto.randomUUID(),
    title,
    completed: false,
    updatedAt: Date.now(),
  });
}

function toggle({ id, completed }: Todo) {
  // Only the fields you pass change.
  return collection.update({ id, completed: !completed, updatedAt: Date.now() });
}
</script>

<template>
  <form @submit.prevent="add">
    <input name="title" aria-label="New todo" placeholder="New todo" required />
    <button>Add</button>
  </form>
  <ul v-if="data">
    <li v-for="todo in data" :key="todo.id">
      <label>
        <input type="checkbox" :checked="todo.completed" @change="toggle(todo)" />
        {{ todo.title }}
      </label>
      <button @click="collection.delete(todo.id)">Delete</button>
    </li>
  </ul>
  <p v-else-if="error">Could not read the todos: {{ error.message }}</p>
  <p v-else>Loading</p>
</template>
```

```svelte framework=svelte file=src/App.svelte
<script lang="ts">
  import { type Todo, todos } from "./db/schema";
  import { useLiveQuery, useSyncClient } from "./sync";

  const { todos: collection } = useSyncClient().collections;

  const list = useLiveQuery({
    collections: ["todos"], // run again when these change
    query: (db) => db.select().from(todos).orderBy(todos.title),
  });

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const title = String(new FormData(form).get("title"));
    form.reset();
    await collection.insert({
      id: crypto.randomUUID(),
      title,
      completed: false,
      updatedAt: Date.now(),
    });
  }

  function toggle({ id, completed }: Todo) {
    // Only the fields you pass change.
    return collection.update({ id, completed: !completed, updatedAt: Date.now() });
  }
</script>

<form onsubmit={add}>
  <input name="title" aria-label="New todo" placeholder="New todo" required />
  <button>Add</button>
</form>
{#if list.data}
  <ul>
    {#each list.data as todo (todo.id)}
      <li>
        <label>
          <input type="checkbox" checked={todo.completed} onchange={() => toggle(todo)} />
          {todo.title}
        </label>
        <button onclick={() => collection.delete(todo.id)}>Delete</button>
      </li>
    {/each}
  </ul>
{:else if list.error}
  <p>Could not read the todos: {list.error.message}</p>
{:else}
  <p>Loading</p>
{/if}
```

```tsx framework=solid file=src/App.tsx
import { For, Show } from "solid-js";
import { type Todo, todos } from "./db/schema";
import { useLiveQuery, useSyncClient } from "./sync";

export default function App() {
  return (
    <>
      <AddTodo />
      <TodoList />
    </>
  );
}

function AddTodo() {
  const client = useSyncClient();

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const title = String(new FormData(form).get("title"));
    form.reset();
    await client.collections.todos.insert({
      id: crypto.randomUUID(),
      title,
      completed: false,
      updatedAt: Date.now(),
    });
  }

  return (
    <form onSubmit={add}>
      <input name="title" aria-label="New todo" placeholder="New todo" required />
      <button>Add</button>
    </form>
  );
}

function TodoList() {
  const list = useLiveQuery({
    collections: ["todos"], // run again when these change
    query: (db) => db.select().from(todos).orderBy(todos.title),
  });

  return (
    <Show
      when={list.data}
      fallback={
        <p>{list.error ? `Could not read the todos: ${list.error.message}` : "Loading"}</p>
      }
    >
      <ul>
        {/* Each result has new objects. The key keeps the element of a todo. */}
        <For each={list.data} keyed={(todo) => todo.id}>
          {(todo) => <TodoItem todo={todo()} />}
        </For>
      </ul>
    </Show>
  );
}

function TodoItem(props: { todo: Todo }) {
  const { todos } = useSyncClient().collections;
  return (
    <li>
      <label>
        <input
          type="checkbox"
          checked={props.todo.completed}
          // Only the fields you pass change.
          onChange={(event) =>
            todos.update({
              id: props.todo.id,
              completed: event.currentTarget.checked,
              updatedAt: Date.now(),
            })
          }
        />
        {props.todo.title}
      </label>{" "}
      <button onClick={() => todos.delete(props.todo.id)}>Delete</button>
    </li>
  );
}
```

The template already shows `App` on the page, so its other files need no change.

Run `npm run dev` and try this:

- Add a few todos, then **reload**. They are still there.
- Open the app in a **second tab** and add a todo there. The first tab updates by itself.

> [!WARNING]
> Always write through the client's `collections`. If you write with Drizzle directly (`dbAdapter.db.insert(...)`), Ez Sync does not see the change and never syncs it. Reading with Drizzle is fine.

## Step 7: sync with Firestore

1. Install the adapter: `npm install @ez-kits/sync-client-firebase firebase`.
2. Create a Firebase project and a Firestore database in the [Firebase console](https://console.firebase.google.com). For this tutorial, start Firestore in **test mode** (open rules).
3. Copy your web app config from **Project settings**, then **Your apps**.
4. Create the **sync adapter** and pass it to the client:

```ts framework=react file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { createSyncClientReact } from "@ez-kits/sync-client-react";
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

export const { syncClient, SyncClientProvider, useSyncClient, useLiveQuery } =
  createSyncClientReact({ collections: [todosCollection], dbAdapter, syncAdapter });

// Start syncing. Safe to call in every tab: only the leader tab really syncs.
syncClient.startSync();
```

```ts framework=vue file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { createSyncClientVue } from "@ez-kits/sync-client-vue";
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

export const { syncClient, useSyncClient, useLiveQuery } =
  createSyncClientVue({ collections: [todosCollection], dbAdapter, syncAdapter });

// Start syncing. Safe to call in every tab: only the leader tab really syncs.
syncClient.startSync();
```

```ts framework=svelte file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { createSyncClientSvelte } from "@ez-kits/sync-client-svelte";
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

export const { syncClient, useSyncClient, useLiveQuery } =
  createSyncClientSvelte({ collections: [todosCollection], dbAdapter, syncAdapter });

// Start syncing. Safe to call in every tab: only the leader tab really syncs.
syncClient.startSync();
```

```ts framework=solid file=src/sync.ts
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { createSyncClientSolid } from "@ez-kits/sync-client-solid";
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

export const { syncClient, useSyncClient, useLiveQuery } =
  createSyncClientSolid({ collections: [todosCollection], dbAdapter, syncAdapter });

// Start syncing. Safe to call in every tab: only the leader tab really syncs.
syncClient.startSync();
```

Reload the app and add a todo. It appears in the Firestore console, and a todo that you change in the console changes in the app.

> [!WARNING]
> **Todos that you added before this step are not sent.** Ez Sync records a write for the server only while a sync adapter is set. A todo that you add now does sync.

If you add sync to an app that people already use, save the old rows once more in each browser:

```ts file=src/send-old-todos.ts
import { syncClient } from "./sync";

export async function sendOldTodos() {
  if (localStorage.getItem("old-todos-sent")) return;
  await syncClient.collections.todos.upsertMany(await syncClient.collections.todos.getMany());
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

- [Use it in your components](../guides/components.md): search, sync status, the first download and one client per user.
- [How it works](concepts.md): the outbox, conflicts and many tabs.
- [Syncing](../guides/syncing.md): status, offline, and the first download.
- [Accounts](../guides/accounts.md): sign in, sign out, and one database for each user.
- [Resolve conflicts](../guides/conflict-resolution.md): two devices edit the same todo.
- [Handle rejected writes](../guides/rejected-writes.md): the server says no.
:::only{react}
- A [complete app](https://github.com/Ez-Kits/sync/tree/main/examples/todo-react-drizzle-firestore) with React, Drizzle and Firestore.
:::

:::only{vue}
- The [example for Vue](https://github.com/Ez-Kits/sync/tree/main/examples/client-vue), with a filter and the number of pending writes.
:::

:::only{svelte}
- The [example for Svelte](https://github.com/Ez-Kits/sync/tree/main/examples/client-svelte), with a filter and the number of pending writes.
:::

:::only{solid}
- The [example for Solid](https://github.com/Ez-Kits/sync/tree/main/examples/client-solid), with a filter and the number of pending writes.
:::
