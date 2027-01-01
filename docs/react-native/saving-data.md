---
title: Save changes in React Native
sidebarTitle: Save changes
description: Insert, update and delete rows, alone or together.
---

A write is saved on the device right away, also without a network. Ez Sync sends it when it can.

## Save one row

```ts
import { randomUUID } from "expo-crypto";
import { syncClient, todos } from "./sync";

const rows = syncClient.collection(todos);
const id = randomUUID();

await rows.insert({ id, title: "Buy milk", completed: false, updatedAt: Date.now() });
await rows.update({ id, completed: true, updatedAt: Date.now() });
await rows.delete(id);
```

`update` takes the fields to change, with the key. The other fields keep their values.

Inserting a row whose key exists replaces that row. Each call rejects when the row could not be saved, such as when a column of [its table](tables-and-sql.md) may not be empty. A server that cannot be reached is not an error here.

## Save several rows together

Put them in one `write`. If one fails, none is saved:

```ts
import { randomUUID } from "expo-crypto";
import { syncClient, todos } from "./sync";

const newTodo = (title: string) => ({
  id: randomUUID(),
  title,
  completed: false,
  updatedAt: Date.now(),
});

await syncClient.write((writes) => {
  writes.insert(todos, newTodo("Buy milk"));
  writes.insert(todos, newTodo("Buy bread"));
  writes.delete(todos, "todo-1");
});
```

## Use a key of several fields

The key is `id`, unless you say otherwise. For a composite key, name its fields:

```ts file=members.ts
import { syncCollection } from "@ez-kits/sync-client-react-native";

export interface Member {
  groupId: string;
  userId: string;
  role: string;
}

export const members = syncCollection<Member>("members", { key: ["groupId", "userId"] });
```

`get` and `delete` then take an object with these fields: `syncClient.collection(members).get({ groupId: "home", userId: "ana" })`.

## Which values you can save

Rows sync as JSON. Save a date as a number, as `updatedAt` does, or as text. Whole numbers are exact up to 2⁵³.
