import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzlePgDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/pg";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";

// A pgTable does not mark its primary key in its type, so name it here.
export const todosCollection = defineDrizzleCollection({
  name: "todos",
  table: todos,
  primaryField: "id",
});

/** PGlite speaks Postgres, so the Drizzle adapter uses its Postgres dialect. */
const dbAdapter = createDrizzlePgDBAdapter({ dbStorage, collections: [todosCollection] });

export const client = createSyncClient({ collections: [todosCollection], dbAdapter });
