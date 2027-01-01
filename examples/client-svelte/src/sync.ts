import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientSvelte } from "@ez-kits/sync-client-svelte";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

/** One client for the app, with functions typed from its collections. */
export const { syncClient, useLiveQuery, usePendingWrites } = createSyncClientSvelte({
  collections: [todosCollection],
  dbAdapter,
});
