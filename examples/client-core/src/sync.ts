import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";
import { createRestSyncAdapter } from "./rest-sync-adapter.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const collections = [todosCollection];

const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections });

export const client = createSyncClient({
  collections,
  dbAdapter,
  // The adapter from docs/extending/custom-sync-adapter.md, against the API in server/api.ts.
  syncAdapter: createRestSyncAdapter({ baseUrl: "/api", collections, pollIntervalMs: 1000 }),
});

// Pull remote changes and push local writes. Only the leader tab talks to the backend.
client.startSync();
