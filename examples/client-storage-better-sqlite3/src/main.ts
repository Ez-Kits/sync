import { randomUUID } from "node:crypto";
import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createBetterSqlite3DBStorage } from "@ez-kits/sync-client-storage-better-sqlite3";
import { migrate } from "./db/migrations.ts";
import { todos } from "./db/schema.ts";

const dbStorage = createBetterSqlite3DBStorage({ filename: "todos.db", migrate });
const collections = [defineDrizzleCollection({ name: "todos", table: todos })];
const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections });
// No sync adapter: this app is local only. Add one and call `client.startSync()` to sync.
const client = createSyncClient({ collections, dbAdapter });

const [command = "list", ...words] = process.argv.slice(2);
const text = words.join(" ");

switch (command) {
  case "list":
    break;
  case "add":
    await client.collections.todos.insert({
      id: randomUUID(),
      title: text,
      completed: false,
      updatedAt: Date.now(),
    });
    break;
  case "done": {
    const found = (await client.collections.todos.getMany()).find(({ title }) => title === text);
    if (!found) console.error(`No todo is called "${text}".`);
    else {
      await client.collections.todos.update({
        id: found.id,
        completed: true,
        updatedAt: Date.now(),
      });
    }
    break;
  }
  case "reset":
    await client.dispose({ deleteDatabase: true });
    console.log("Deleted todos.db.");
    process.exit();
  default:
    console.error(`Unknown command "${command}". Use list, add, done or reset.`);
}

for (const { title, completed } of await client.collections.todos.getMany()) {
  console.log(`${completed ? "[x]" : "[ ]"} ${title}`);
}
await client.dispose();
