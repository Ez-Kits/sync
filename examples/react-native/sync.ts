import { createSyncClient, durableObject, syncCollection } from "@ez-kits/sync-client-react-native";
import { Platform } from "react-native";

/** The same fields as `examples/sync-durable-object/src/db/schema.ts`. */
export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}

export const todos = syncCollection<Todo>("todos");

/** `wrangler dev` on this computer, as the simulator and the Android emulator reach it. */
const host = Platform.OS === "android" ? "10.0.2.2" : "localhost";

/** One client for as long as the app runs. */
export const client = createSyncClient({
  database: "todos.db",
  collections: [todos],
  servers: [
    durableObject({
      url: `http://${host}:8787/api/sync`,
      // The example server's demo token: `<user>.<expiresAt>`.
      token: () => `demo.${Date.now() + 3_600_000}`,
    }),
  ],
});

client.syncWhileVisible();
