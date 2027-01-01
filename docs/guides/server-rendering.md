---
title: Server rendering
description: Render the page on the server, and open the database in the browser.
demo: false
---

The database of Ez Sync is in the browser. A server that renders your page has no Web Workers and no IndexedDB, and it does not know the user's local rows. So let the server render the page around your data, and load everything that uses Ez Sync in the browser only.

:::only{react}
This page uses Next.js with the App Router. The rule is the same for [other frameworks](#other-frameworks).
:::

:::only{react}
## Set up Next.js

Follow steps 1 to 5 of the [quick start](../getting-started/quick-start-components.md) in your Next.js project. One file is different. Next.js has no `?url` import, so the worker gets the address of sql.js's `.wasm` file with `new URL`:

```ts framework=react file=src/db/worker.ts
import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  destroySqlJsDatabase,
  openSqlJsEngine,
  type SqlJsEngineOptions,
} from "@ez-kits/sync-client-storage-sqljs/worker";
import { migrate } from "./migrations";

const wasmUrl = new URL("sql.js/dist/sql-wasm.wasm", import.meta.url).href;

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

## Load your data component in the browser

Put the component that reads your data in a file of its own. This is the app of the quick start:

```tsx framework=react file=src/app/Todos.tsx
import { type Todo, todos } from "../db/schema";
import { SyncClientProvider, useLiveQuery, useSyncClient } from "../sync";

export default function Todos() {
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

Load it with `ssr: false`. That is allowed only in a client component, so it needs a small file between the page and the component:

```tsx framework=react file=src/app/TodosLoader.tsx
"use client";

import dynamic from "next/dynamic";

export const Todos = dynamic(() => import("./Todos"), {
  ssr: false,
  loading: () => <p>Loading</p>,
});
```

The page itself stays a server component:

```tsx framework=react file=src/app/page.tsx
import { Todos } from "./TodosLoader";

export default function Page() {
  return (
    <main>
      <h1>Todos</h1>
      <Todos />
    </main>
  );
}
```

The server sends the heading and "Loading". The browser then opens the database and shows the todos.

> [!WARNING]
> **`"use client"` alone is not enough.** Next.js renders client components on the server too, so `sync.ts` would run there. Import `sync.ts` only from files that are loaded with `ssr: false`.
:::

## Other frameworks

Import the module that creates the client only in code that never runs on the server:

- In **Nuxt**, wrap the component in `<ClientOnly>` and load it lazily, or name it `Todos.client.vue`.
- In **SvelteKit**, set `export const ssr = false` in the page's `+page.ts`.
- In **Astro**, use `client:only` on the component.
- Anywhere, `await import("./sync")` inside a function that runs after the page has loaded.

Only the Next.js version was tested. Its steps are on this page when you choose React.

## Content that has to be in the HTML

A search engine or a link preview sees only what the server renders. For a public page, read the data from your server's database, as you would without Ez Sync. Use Ez Sync for the part of the app where people work on their own data.

## Next

- [Use it in your components](components.md)
- [Fix common problems](troubleshooting.md)
