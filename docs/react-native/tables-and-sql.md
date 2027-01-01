---
title: Query with SQL in React Native
sidebarTitle: Query with SQL
description: Keep a collection in a table, and sort, filter and join it with SQL.
---

Without a table, Ez Sync keeps rows as JSON, and you sort and filter them in JavaScript. That reads every row each time. For more than a few thousand rows, or to join collections, give the collection a table.

## Give the collection a table

Name the table in `table`, and create it with a migration that has a column for each field:

```ts file=sync.ts {10,15-22}
import { createSyncClientReactNative, syncCollection } from "@ez-kits/sync-client-react-native";

export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}

export const todos = syncCollection<Todo>("todos", { table: "todos" });

export const { syncClient, useLiveQuery } = createSyncClientReactNative({
  database: "todos.db",
  collections: [todos],
  migrations: [
    `CREATE TABLE todos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      completed BOOLEAN NOT NULL,
      updatedAt INTEGER NOT NULL
    )`,
  ],
});
```

SQLite has no booleans or lists. Declare such columns as `BOOLEAN` or `JSON`, and they come back as in your type. A field such as `tags: string[]` needs a column `tags JSON NOT NULL`.

A collection that had no table before moves its rows there by itself.

## Run a live query

`useLiveQuery` runs a query now, and again after each change to the collections you list, from this device or another one:

```tsx file=OpenTodos.tsx {5-13}
import { Text } from "react-native";
import { syncClient, type Todo, todos, useLiveQuery } from "./sync";

export function OpenTodos({ search }: { search: string }) {
  const { data = [] } = useLiveQuery({
    collections: [todos],
    query: () =>
      syncClient.query<Todo>(
        "SELECT * FROM todos WHERE NOT completed AND title LIKE ? ORDER BY updatedAt DESC",
        [`%${search}%`],
      ),
    deps: [search],
  });
  return data.map((todo) => <Text key={todo.id}>{todo.title}</Text>);
}
```

List every collection that the query reads, and in `deps` every value that it uses from the component.

## Query outside a component

Use `syncClient.query` once, or `syncClient.liveQuery`:

```ts
import { syncClient, type Todo, todos } from "./sync";

const [count] = await syncClient.query<{ total: number }>("SELECT COUNT(*) AS total FROM todos");

const stop = syncClient.liveQuery({
  collections: [todos],
  query: () => syncClient.query<Todo>("SELECT * FROM todos ORDER BY title"),
  onData: (list) => console.log(`${list.length} todos`),
});
```

## Change a table later

Each migration runs once per database, in order. Add a new one at the end, and never edit or remove one that users already ran:

```ts
const migrations = [createTodos, "ALTER TABLE todos ADD COLUMN note TEXT"];
```

## Rules for tables

- **Queries only read.** Save changes [through the client](saving-data.md), so that they sync.
- **No foreign keys between synced tables.** Their rows can arrive in any order, and SQLite would refuse a todo that comes before its list. Join on the id instead.
- **Values are JSON.** Save a date as a number or as text. Binary columns do not work.
