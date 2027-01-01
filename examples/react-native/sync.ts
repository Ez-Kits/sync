import { createSyncClientReactNative, durableObject } from "@ez-kits/sync-client-react-native";
import { createDrizzle, drizzleCollection } from "@ez-kits/sync-client-react-native/drizzle";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { Platform } from "react-native";

/** The same fields as `examples/sync-durable-object/src/db/schema.ts`. */
export const todos = sqliteTable("todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  completed: integer({ mode: "boolean" }).notNull(),
  updatedAt: integer().notNull(),
});

export const todosCollection = drizzleCollection("todos", todos);

/** `wrangler dev` on this computer, as the simulator and the Android emulator reach it. */
const host = Platform.OS === "android" ? "10.0.2.2" : "localhost";

/** One client for as long as the app runs, and the hooks that use it. */
export const { syncClient, useLiveQuery, usePendingWrites } = createSyncClientReactNative({
  database: "todos.db",
  collections: [todosCollection],
  // Each one runs once on a device. To change the table later, add another at the end.
  migrations: [
    `CREATE TABLE todos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    )`,
  ],
  servers: [
    durableObject({
      url: `http://${host}:8787/api/sync`,
      // The example server's demo token: `<user>.<expiresAt>`.
      token: () => `demo.${Date.now() + 3_600_000}`,
    }),
  ],
});

syncClient.syncWhileVisible();

/** Reads the client's tables. */
export const db = createDrizzle(syncClient);
