import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientVue } from "@ez-kits/sync-client-vue";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

/** One client for the app, with composables typed from its collections. */
export const { syncClient, useLiveQuery, usePendingWrites } = createSyncClientVue({
  collections: [todosCollection],
  dbAdapter,
});
