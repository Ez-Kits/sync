---
title: React Native
description: Save and sync the data of a React Native or Expo app, on the native engine.
demo: false
---

`@ez-kits/sync-client-react-native` runs the sync engine of the [iOS](ios.md) and [Android](android.md) libraries, outside the JavaScript thread. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your [Durable Objects server](../backends/durable-objects.md). One server can serve your web, React Native, iOS and Android apps.

It needs React Native 0.87 or newer. To use another backend, [write an adapter](#sync-with-your-own-server).

## Add the package

In an Expo app:

```bash
npx expo install @ez-kits/sync-client-react-native
```

It contains native code, so it does not run in Expo Go. Make a development build with `npx expo run:ios` and `npx expo run:android`.

Without Expo, install the package and the pods, then build the app again:

```bash
npm install @ez-kits/sync-client-react-native
npx pod-install
```

## Open the client

Describe your collections, and open one client in a file of its own. `syncWhileVisible()` syncs while the app is on screen and pauses in the background:

```ts file=sync.ts
import { createSyncClient, durableObject, syncCollection } from "@ez-kits/sync-client-react-native";
import { getIdToken } from "./auth"; // your auth provider

export interface Todo {
  id: string;
  title: string;
  done: boolean;
}

export interface Member {
  groupId: string;
  userId: string;
  role: string;
}

export const todos = syncCollection<Todo>("todos");
export const members = syncCollection<Member>("members", ["groupId", "userId"]);

export const client = createSyncClient({
  database: "app.db",
  collections: [todos, members],
  servers: [durableObject({ url: "https://my-app.example.com/api/sync", token: getIdToken })],
});

client.syncWhileVisible();
```

The name and the fields of a collection must match the ones on the server. The key is `id`, unless you name other fields. You do not create tables on the device.

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your function throws, Ez Sync tries again later.

Leave out `servers` to only store the data on the device.

## Show rows that stay up to date

`useRows` gives you every row, and renders again after a change from this device or another one:

```tsx file=TodoList.tsx {6}
import { useRows } from "@ez-kits/sync-client-react-native";
import { FlatList, Text } from "react-native";
import { client, todos } from "./sync";

export function TodoList() {
  const { data, isPending, error } = useRows(client, todos);

  if (error) return <Text>{error.message}</Text>;
  if (isPending) return <Text>Loading</Text>;
  return (
    <FlatList
      data={data}
      keyExtractor={(todo) => todo.id}
      renderItem={({ item }) => <Text>{item.title}</Text>}
    />
  );
}
```

Rows come in the order of their keys, so sort and filter them in JavaScript. A row that did not change stays the same object, so a memoized list item does not render again. For one row, use `useRow(client, todos, "todo-1")`.

To read once, outside a component, use `all` or `get`:

```ts
import { client, todos } from "./sync";

const list = await client.collection(todos).all();
const todo = await client.collection(todos).get("todo-1");
```

## Save changes

A write is saved on the device right away, also without a network. Ez Sync sends it when it can.

```ts
import { client, todos } from "./sync";

const rows = client.collection(todos);

await rows.insert({ id: "todo-1", title: "Buy milk", done: false });
await rows.update({ id: "todo-1", done: true });
await rows.delete("todo-1");
```

`update` takes the fields to change, with the key. The other fields keep their values.

React Native has no `crypto.randomUUID()`. For new keys, use a package such as `expo-crypto`.

To save several writes together, put them in one `write`. If one fails, none is saved:

```ts
import { client, members, todos } from "./sync";

await client.write((writes) => {
  writes.insert(members, { groupId: "home", userId: "ana", role: "owner" });
  writes.insert(todos, { id: "todo-2", title: "Invite Ben", done: false });
});
```

## Decide conflicts

A conflict is a record that changed on the server while this device had its own unsent change. The local change wins, unless you pass `resolveConflict`:

```ts {7-10}
import { createSyncClient } from "@ez-kits/sync-client-react-native";
import { todos } from "./sync";

export const client = createSyncClient({
  database: "app.db",
  collections: [todos],
  resolveConflict: ({ remote, local }) => {
    if (remote.type === "delete" || !local) return "remote";
    return { data: { ...local, done: local.done || remote.data.done } };
  },
});
```

Return `"local"`, `"remote"` or `{ data }` with the row to save and send. The database waits for the answer, so decide quickly and do not use the client in it. With several collections, check `remote.collection` first.

The policies of [`@ez-kits/sync-client-conflict-resolution`](conflict-resolution.md), such as `mergeFields`, work here too.

## Show what is waiting, and what was refused

`usePendingWrites` counts the writes that the server does not have yet:

```tsx file=Status.tsx {6}
import { usePendingWrites } from "@ez-kits/sync-client-react-native";
import { Text } from "react-native";
import { client } from "./sync";

export function Status() {
  const count = usePendingWrites(client);
  return <Text>{count === 0 ? "Everything is synced" : `${count} waiting to sync`}</Text>;
}
```

A write that the server refuses for good is set aside, so that other records keep syncing:

```ts
import { client } from "./sync";

client.subscribe((event) => {
  if (event.type !== "writeRejected") return;
  console.warn(`The server refused a change to ${event.collection}: ${event.reason}`);
  void client.discard(event.writeId);
});
```

`discard` stops sending it. The row on the device keeps its value until you change it. To send refused writes again, such as after the user signed in, call `client.retryRejected()`.

## Sync with your own server

A sync adapter connects the client to any server. It is the same `SyncAdapter` as on the web, so [Your own backend](../backends/custom.md) tells how to write one, and your web and React Native apps can share it. Import the errors and types from this package:

```ts file=restAdapter.ts
import { PushRejectedError, type SyncAdapter } from "@ez-kits/sync-client-react-native";

export function createRestSyncAdapter(server: string): SyncAdapter {
  return {
    async pull({ checkpoint = {}, commitChanges, onCaughtUp }) {
      const response = await fetch(`${server}/sync/todos?since=${checkpoint.todos ?? ""}`);
      if (!response.ok) throw new Error(`The server answered ${response.status}`);
      const { changes, cursor } = await response.json();
      commitChanges({
        changes: changes.map((change: any) =>
          change.deleted
            ? { type: "delete", collection: "todos", id: change.id }
            : { type: "update", collection: "todos", data: change.data },
        ),
        checkpoint: { todos: cursor },
      });
      onCaughtUp?.();
    },

    async push({ events, commitChanges }) {
      const response = await fetch(`${server}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events }),
      });
      if (response.status === 403) throw new PushRejectedError("The server refused the change");
      if (!response.ok) throw new Error(`The server answered ${response.status}`);
      await commitChanges({ events });
    },
  };
}
```

This one pulls once each time syncing starts. To get later changes too, listen to your server or ask again on a timer, and return a function that stops it.

Pass the adapter in `servers`. A server can sync some of the collections, and one without a list syncs all the others:

```ts
import { createSyncClient, durableObject } from "@ez-kits/sync-client-react-native";
import { getIdToken } from "./auth";
import { createRestSyncAdapter } from "./restAdapter";
import { members, todos } from "./sync";

export const client = createSyncClient({
  database: "app.db",
  collections: [todos, members],
  servers: [
    { ...createRestSyncAdapter("https://api.example.com"), collections: ["todos"] },
    durableObject({ url: "https://my-app.example.com/api/sync", token: getIdToken }),
  ],
});
```

## Good to know

- **Not the web client.** `@ez-kits/sync-client-core` needs WebAssembly, which React Native does not have. Packages that build on it, such as the Drizzle, TypeORM and Firebase ones, do not run in React Native either.
- **CocoaPods on iOS.** React Native's experimental setup without CocoaPods is not supported yet.
- **No sync in the background.** Writes made before the app left the screen are safe, and are sent when it is open again.
- **One client per file.** Create the client outside your components. In development, Fast Refresh can run its file again: the new client then closes the old one, and a warning tells you so.
- **One file per user.** When another user signs in, call `client.close()`, and create a client with another `database`.
- **Values are JSON.** Save a date as a number or as text. Whole numbers are exact up to 2⁵³.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/react-native) and the [API reference](../api/react-native.md).
