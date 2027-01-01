---
title: Conflicts and rejected writes in React Native
sidebarTitle: Conflicts and rejected writes
description: Decide which change wins, and handle writes that the server will not take.
---

## Show what is waiting

`usePendingWrites` counts the writes that the server does not have yet, rejected ones included. Like the other hooks, it comes from [`createSyncClientReactNative`](quick-start.md):

```tsx file=Status.tsx {5}
import { Text } from "react-native";
import { usePendingWrites } from "./sync";

export function Status() {
  const count = usePendingWrites();
  return <Text>{count === 0 ? "Everything is synced" : `${count} waiting to sync`}</Text>;
}
```

## Decide conflicts

A conflict is a record that changed on the server while this device had its own unsent change. The local change wins, unless you pass `resolveConflict`. This one keeps the newer change:

```ts {7-10}
import { createSyncClientReactNative } from "@ez-kits/sync-client-react-native";
import { todos } from "./sync";

export const { syncClient, usePendingWrites } = createSyncClientReactNative({
  database: "todos.db",
  collections: [todos],
  resolveConflict: ({ remote, local }) => {
    if (remote.type === "delete" || !local) return "remote";
    return local.updatedAt >= remote.data.updatedAt ? "local" : "remote";
  },
});
```

Return `"local"`, `"remote"`, or a merged row to save and send, such as `{ data: { ...remote.data, completed: local.completed || remote.data.completed } }`.

The database waits for the answer, so decide quickly and do not use the client in it. With several collections, check `remote.collection` first.

The policies of [`@ez-kits/sync-client-conflict-resolution`](../guides/conflict-resolution.md), such as `lastWriteWins` and `mergeFields`, work here too.

## Handle rejected writes

A write that the server rejects for good is set aside, so that other records keep syncing:

```ts
import { syncClient } from "./sync";

syncClient.subscribe((event) => {
  if (event.type !== "writeRejected") return;
  console.warn(`The server rejected a change to ${event.collection}: ${event.reason}`);
  void syncClient.discard(event.writeId);
});
```

`discard` stops sending it. The row on the device keeps its value until you change it.

To send rejected writes again, such as after the user signed in, call `syncClient.retryRejected()`.
