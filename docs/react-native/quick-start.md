---
title: React Native quick start
sidebarTitle: Quick start
description: Build a todo list for React Native or Expo that works offline.
demo: false
---

`@ez-kits/sync-client-react-native` runs the sync engine of the [iOS](../ios/quick-start.md) and [Android](../android/quick-start.md) libraries, outside the JavaScript thread. Your app reads and writes a database on the device, and Ez Sync keeps it in step with your server.

In this guide you build a todo list that works offline, and then sync it. The finished app is in [examples/react-native](https://github.com/Ez-Kits/sync/tree/main/examples/react-native).

> [!WARNING]
> **The package is not released yet.** Its first version will be 0.5.1. The version that npm shows now is an empty placeholder, so step 1 does not give you a working app until then.

You need React Native 0.87 or newer, with the New Architecture. This is not the web client: see [What does not work in React Native](testing-and-troubleshooting.md#what-does-not-work-in-react-native).

## Step 1: add the package

In an Expo app:

```bash
npx expo install @ez-kits/sync-client-react-native expo-crypto
```

It contains native code, so it does not run in Expo Go. Make a development build with `npx expo run:ios` and `npx expo run:android`.

Without Expo, install the package and the pods, then build the app again:

```bash
npm install @ez-kits/sync-client-react-native
npx pod-install
```

React Native has no `crypto.randomUUID()`. This guide takes it from `expo-crypto`. Without Expo, use another package that makes UUIDs.

## Step 2: describe your todos and open the client

A **collection** is one kind of record that your app syncs. Describe it, and open one client in a file of its own:

```ts file=sync.ts
import { createSyncClientReactNative, syncCollection } from "@ez-kits/sync-client-react-native";

export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}

export const todos = syncCollection<Todo>("todos");

export const { syncClient, useRows } = createSyncClientReactNative({
  database: "todos.db",
  collections: [todos],
});

syncClient.ready.catch((error) => console.error("Could not open the database", error));
syncClient.syncWhileVisible();
```

`createSyncClientReactNative` opens the client, and gives you hooks that use it. Export the ones you need, here `useRows`. They work in every component, without a provider.

The key is `id`, unless you [name other fields](saving-data.md#use-a-key-of-several-fields). The name and the fields of a collection must match the ones on the server.

`syncWhileVisible()` syncs while the app is on screen and pauses in the background. It has nothing to do yet, since there is no server until step 4.

## Step 3: show and add todos

`useRows` gives you every row, and renders again after each change:

```tsx file=App.tsx {6}
import { randomUUID } from "expo-crypto";
import { Button, FlatList, Text, View } from "react-native";
import { syncClient, todos, useRows } from "./sync";

export default function App() {
  const { data = [], error } = useRows(todos);
  const rows = syncClient.collection(todos);

  return (
    <View style={{ flex: 1, paddingTop: 64 }}>
      <Button
        title="Add"
        onPress={() =>
          rows.insert({ id: randomUUID(), title: "Buy milk", completed: false, updatedAt: Date.now() })
        }
      />
      {error && <Text>{error.message}</Text>}
      <FlatList
        data={[...data].sort((a, b) => b.updatedAt - a.updatedAt)}
        keyExtractor={(todo) => todo.id}
        renderItem={({ item }) => (
          <Text
            onPress={() =>
              rows.update({ id: item.id, completed: !item.completed, updatedAt: Date.now() })
            }
          >
            {item.completed ? "✓ " : ""}
            {item.title}
          </Text>
        )}
      />
    </View>
  );
}
```

Run the app, add a few todos, and start it again. They are still there.

## Step 4: sync

The server that comes with Ez Sync runs on Cloudflare: see [Durable Objects](../backends/durable-objects.md). One server can serve your React Native, web, iOS and Android apps. For any other backend, [write an adapter](own-server.md).

Pass the server to the client:

```ts file=sync.ts {3,6,20}
import {
  createSyncClientReactNative,
  durableObject,
  syncCollection,
} from "@ez-kits/sync-client-react-native";
import { getIdToken } from "./auth"; // your auth provider

export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}

export const todos = syncCollection<Todo>("todos");

export const { syncClient, useRows } = createSyncClientReactNative({
  database: "todos.db",
  collections: [todos],
  servers: [durableObject({ url: "https://my-app.example.com/api/sync", token: getIdToken })],
});

syncClient.ready.catch((error) => console.error("Could not open the database", error));
syncClient.syncWhileVisible();
```

The token is what your Worker checks. Ez Sync asks for one each time it connects, and when the server says that the old one ran out. If your function throws, Ez Sync tries again later.

Run the app again. The todos that you added before are sent too, and a todo that you add on another device appears by itself.

## Next steps

- [Show data](reading-data.md): one row, live lists and the first download.
- [Query with SQL](tables-and-sql.md) or [with Drizzle](drizzle.md): sort, filter and join on the device.
- [Save changes](saving-data.md): several writes at once, or only some fields.
- [Conflicts and rejected writes](conflicts-and-rejected-writes.md): when the server disagrees.
- [Accounts](accounts.md): sign in, sign out, and one database for each user.
- [Fix common problems](testing-and-troubleshooting.md), and test your code.
- [React Native API](../api/react-native.md): everything the package exports.
