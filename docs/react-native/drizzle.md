---
title: Query with Drizzle in React Native
sidebarTitle: Query with Drizzle
description: Describe your tables with Drizzle, and write typed queries.
---

With [Drizzle](https://orm.drizzle.team), you write queries in TypeScript instead of SQL, as in your web app:

```bash
npm install drizzle-orm@1.0.0-rc.5
```

## Describe the table

`drizzleCollection` makes a collection from a Drizzle table, and `createDrizzle` reads the client's database:

```ts file=sync.ts {12,27}
import { createSyncClient } from "@ez-kits/sync-client-react-native";
import { createDrizzle, drizzleCollection } from "@ez-kits/sync-client-react-native/drizzle";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const todos = sqliteTable("todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  completed: integer({ mode: "boolean" }).notNull(),
  updatedAt: integer().notNull(),
});

export const todosCollection = drizzleCollection("todos", todos);

export const client = createSyncClient({
  database: "todos.db",
  collections: [todosCollection],
  migrations: [
    `CREATE TABLE todos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    )`,
  ],
});

export const db = createDrizzle(client);
```

`drizzle-kit generate` writes the SQL of the migrations for you.

## Use it in a live query

```tsx file=OpenTodos.tsx {9-10}
import { useLiveQuery } from "@ez-kits/sync-client-react-native";
import { desc, eq } from "drizzle-orm";
import { Text } from "react-native";
import { client, db, todos, todosCollection } from "./sync";

export function OpenTodos() {
  const { data = [] } = useLiveQuery(client, {
    collections: [todosCollection],
    query: () =>
      db.select().from(todos).where(eq(todos.completed, false)).orderBy(desc(todos.updatedAt)),
  });
  return data.map((todo) => <Text key={todo.id}>{todo.title}</Text>);
}
```

`db` only reads. [Save changes](saving-data.md) through `client.collection(todosCollection)`, so that they sync.

## Which columns work

A column must have the name of its field. Rows sync as JSON, so store a date as a number or as text: `drizzleCollection` does not accept `timestamp`, `blob` and `bigint` columns.

The `@ez-kits/sync-client-drizzle-adapter` package is for the web client. You do not need it here.
