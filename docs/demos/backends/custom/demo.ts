import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { defineDemo, pretend } from "ez-demo";
import { startServer } from "~/rest-server";
import { showDevice, showSides } from "~/sides";
import { newTodo } from "~/todos";
import useFakeAdapter from "./a-fake-adapter-for-tests/src/example";
import { createMemorySyncAdapter } from "./a-fake-adapter-for-tests/src/memory-sync-adapter";
import { migrate } from "./shared/src/db/migrations";
import { openAdapter, openStorage, todosCollection } from "./shared/src/setup";
import useIt from "./use-it/src/example";

const projectsCollection = defineDrizzleCollection({
  name: "projects",
  table: sqliteTable("projects", { id: text().primaryKey(), name: text().notNull() }),
});

export default defineDemo({
  tabs: [
    {
      title: "A REST API",
      hint: "The adapter asks the server for changes every 5 seconds, and sends yours at once.",
      async run(stage) {
        const server = startServer();
        const dbStorage = openStorage(async (db) => {
          await migrate(db);
          await db.exec({ sql: "CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT)", params: [], method: "run" });
        });
        const collections = [todosCollection, projectsCollection];
        pretend({
          todosCollection,
          projectsCollection,
          dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections } as never),
          getToken: async () => "a-token",
        });
        const { client } = await useIt();
        const row = stage.row();
        stage.button("Add here", () => client.collections.todos.insert(newTodo()), row);
        stage.button("Add on the server", () => server.write(newTodo()), row);
        showSides(stage, client, server);
        return () => client.dispose();
      },
    },
    {
      title: "A fake for tests",
      hint: "Runs the guide's example: one todo goes out, and one comes in from nowhere.",
      async run(stage) {
        pretend({ createSyncClient, createMemorySyncAdapter, todosCollection, dbAdapter: openAdapter() });
        const button = stage.button("Run it", async () => {
          button.disabled = true;
          const { client, syncAdapter } = await useFakeAdapter();
          showDevice(stage, client);
          const pushed = stage.list("Pushed to the fake");
          const timer = setInterval(
            () => pushed.show(syncAdapter.pushed.map(({ type, collection }) => `${type} in ${collection}`)),
            100,
          );
          stage.onStop(() => clearInterval(timer));
        });
      },
    },
  ],
});
