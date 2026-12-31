import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { dbStorage } from "./db/storage";
import { todos } from "./db/schema";

// 1. A collection: a name, and the table behind it. The primary key is found automatically.
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

// 2. The DB adapter: Drizzle running on the DB storage.
const dbAdapter = createDrizzleSqliteDBAdapter({
  dbStorage,
  collections: [todosCollection],
});

// 3. The sync client: what your app talks to.
export const client = createSyncClient({
  collections: [todosCollection], // the same collections as the adapter
  dbAdapter,
});
