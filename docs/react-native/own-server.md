---
title: Your own server in React Native
sidebarTitle: Your own server
description: Connect the client to any server with a sync adapter in TypeScript.
---

A sync adapter connects the client to any server. It is the same `SyncAdapter` as on the web, so [Your own backend](../backends/custom.md) explains every rule, and one adapter can serve both apps. The difference is the import: errors and types come from this package.

## An adapter for a REST API

This adapter talks to the server in [A small server](../backends/rest-server.md), which you can run and change. It asks for changes every five seconds:

```ts file=restAdapter.ts
import {
  type ChangeEvent,
  PushRejectedError,
  type SyncAdapter,
} from "@ez-kits/sync-client-react-native";

interface Page {
  changes: { id: string; deleted: boolean; data?: Record<string, unknown> }[];
  cursor: string;
}

export function createRestSyncAdapter(server: string, collections: string[]): SyncAdapter {
  return {
    collections,

    pull({ checkpoint = {}, commitChanges, onCaughtUp, onError }) {
      const cursors = { ...checkpoint };
      let timer: ReturnType<typeof setTimeout>;
      let stopped = false;

      const poll = async () => {
        try {
          for (const collection of collections) {
            const since = encodeURIComponent(cursors[collection] ?? "");
            const response = await fetch(`${server}/sync/${collection}?since=${since}`);
            if (!response.ok) throw new Error(`The server answered ${response.status}`);
            const { changes, cursor } = (await response.json()) as Page;
            if (stopped) return;
            if (changes.length === 0) continue;
            commitChanges({
              changes: changes.map(
                ({ id, deleted, data }): ChangeEvent =>
                  deleted
                    ? { type: "delete", collection, id }
                    : { type: "update", collection, data },
              ),
              checkpoint: { [collection]: cursor },
            });
            cursors[collection] = cursor;
          }
          onCaughtUp?.();
          timer = setTimeout(poll, 5000);
        } catch (error) {
          if (!stopped) onError?.(error); // Ez Sync pulls again later
        }
      };
      void poll();

      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },

    async push({ events, commitChanges }) {
      const response = await fetch(`${server}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          events: events.map((event) => ({
            ...event,
            id: event.type === "delete" ? event.id : event.data.id,
          })),
        }),
      });
      if (response.status === 403 || response.status === 422) {
        throw new PushRejectedError("The server rejected the change");
      }
      if (!response.ok) throw new Error(`The server answered ${response.status}`);
      await commitChanges({ events });
    },
  };
}
```

## Use it

Pass the adapter in `servers`:

```ts
import { createSyncClientReactNative } from "@ez-kits/sync-client-react-native";
import { createRestSyncAdapter } from "./restAdapter";
import { todos } from "./sync";

export const { syncClient, useRows } = createSyncClientReactNative({
  database: "todos.db",
  collections: [todos],
  servers: [createRestSyncAdapter("https://api.example.com", ["todos"])],
});
```

## Use several servers

A server can sync some of the collections, and one without a list syncs all the others:

```ts
import { createSyncClientReactNative, durableObject } from "@ez-kits/sync-client-react-native";
import { getIdToken } from "./auth";
import { members } from "./members";
import { createRestSyncAdapter } from "./restAdapter";
import { todos } from "./sync";

export const { syncClient, useRows } = createSyncClientReactNative({
  database: "todos.db",
  collections: [todos, members],
  servers: [
    createRestSyncAdapter("https://api.example.com", ["todos"]),
    durableObject({ url: "https://my-app.example.com/api/sync", token: getIdToken }),
  ],
});
```

A collection that no server syncs stays on the device.
