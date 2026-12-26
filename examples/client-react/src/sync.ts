import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createSyncClientReact } from "@ez-kits/sync-client-react";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

/** One client for the app, with a provider and hooks typed from its collections. */
export const { SyncClientProvider, useSyncClient, useLiveQuery, usePendingWrites } =
  createSyncClientReact({ collections: [todosCollection], dbAdapter });
