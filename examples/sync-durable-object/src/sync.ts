import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createDurableObjectSyncAdapter } from "@ez-kits/sync-durable-object/client";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const collections = [todosCollection];

export const client = createSyncClient({
  collections,
  dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections }),
  syncAdapter: createDurableObjectSyncAdapter({
    // The Worker's route, on this page's origin (the dev server forwards it to `wrangler dev`).
    url: new URL("/api/sync", location.href).href,
    collections,
    // Every device signs in as the same demo user, so they share one object. A real app returns
    // its signed-in user's token here; it is called again on every connect and refresh.
    getToken: () => `demo.${Date.now() + 60 * 60 * 1000}`,
  }),
});

// One WebSocket per device, opened by the leader tab. Changes arrive live.
client.startSync();
