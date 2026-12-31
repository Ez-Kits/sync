---
title: Your own database in React Native
sidebarTitle: Your own database
description: Keep synced rows in the SQLite database that your app already has.
---

If your app already uses SQLite, the client can keep everything in that database. Your own queries then see the synced rows, next to your other tables.

## Share an expo-sqlite database

With [expo-sqlite](https://docs.expo.dev/versions/latest/sdk/sqlite/), give the client a connection of its own:

```ts file=sync.ts {21,24}
import { createSyncClient, expoSqliteAdapter, syncCollection } from "@ez-kits/sync-client-react-native";
import { openDatabaseSync } from "expo-sqlite";

export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}

export const todos = syncCollection<Todo>("todos", { table: "todos" });

export const database = openDatabaseSync("todos.db");
database.execSync("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
database.execSync(`CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  completed BOOLEAN NOT NULL,
  updatedAt INTEGER NOT NULL
)`);
const connection = openDatabaseSync("todos.db", { useNewConnection: true });

export const client = createSyncClient({
  database: expoSqliteAdapter(connection),
  collections: [todos],
});
```

## Read your database

Read with your own library, also in a live query:

```tsx file=TodoList.tsx
import { useLiveQuery } from "@ez-kits/sync-client-react-native";
import { Text } from "react-native";
import { client, database, todos } from "./sync";

export function TodoList() {
  const { data = [] } = useLiveQuery(client, {
    collections: [todos],
    query: () =>
      database.getAllAsync<{ id: string; title: string }>(
        "SELECT id, title FROM todos WHERE NOT completed ORDER BY updatedAt DESC",
      ),
  });
  return data.map((todo) => <Text key={todo.id}>{todo.title}</Text>);
}
```

expo-sqlite gives you the stored values, so a boolean column comes back as `0` or `1`.

## Use another library

For another library, write a [`DatabaseAdapter`](../api/react-native.md#databaseadapter): one function that runs the client's SQL in a transaction.

## Rules

- **Create the tables first**, before you create the client. The client only creates its own, whose names start with `ez_sync_`.
- **Write synced tables through the client.** A change that you make with your library is saved, but never sent. Other tables are yours.
- **Do not drop synced tables.** The client would still count the lost rows as downloaded. Delete the whole file instead.

`client.query` and `createDrizzle` are only for the client's own database. Each statement crosses to JavaScript and back, so a large first download takes longer than in the client's own database.
