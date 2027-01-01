import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientSolid } from "@ez-kits/sync-client-solid";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

/** One client for the app, with primitives typed from its collections. */
export const { syncClient, useLiveQuery, usePendingWrites } = createSyncClientSolid({
  collections: [todosCollection],
  dbAdapter,
});
