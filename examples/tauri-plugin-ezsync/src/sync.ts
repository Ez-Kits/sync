import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";

/** A collection: a name and the Drizzle table behind it. The primary key is found automatically. */
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

/** Drizzle running on the storage. Read with `dbAdapter.db`; write through the client. */
const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

/** No sync adapter: the app works fully offline. See the other examples to add a backend. */
export const client = createSyncClient({ collections: [todosCollection], dbAdapter });
