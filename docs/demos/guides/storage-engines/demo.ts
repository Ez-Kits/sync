import { createSyncClient, type DBStorage } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzlePgDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/pg";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { defineDemo, type Tab } from "ez-demo";
import { lines, newTodo } from "~/todos";

const tab = (
  title: string,
  hint: string,
  load: () => Promise<{ dbStorage: DBStorage; table: never }>,
): Tab => ({
  title,
  hint,
  async run(stage) {
    const list = stage.list("Todos", "Opening the database…");
    const { dbStorage, table } = await load();
    const collections = [defineDrizzleCollection({ name: "todos", table, primaryField: "id" as never })];
    const open = dbStorage.dialect === "postgres" ? createDrizzlePgDBAdapter : createDrizzleSqliteDBAdapter;
    const dbAdapter = open({ dbStorage, collections } as never);
    const client = createSyncClient({ collections, dbAdapter } as never) as unknown as {
      collections: { todos: { insert(row: object): Promise<void>; getMany(): Promise<{ title: string }[]> } };
      liveQuery(options: object): void;
    };
    const { todos } = client.collections;
    const row = stage.row();
    stage.button("Add a todo", () => todos.insert(newTodo()), row);
    stage.button("Reload the demo", () => location.reload(), row);
    const show = async () => list.show(lines((await todos.getMany()).slice(-6)));
    await show();
    client.liveQuery({ query: () => todos.getMany(), onData: show });
    list.pane.dataset.open = "";
  },
});

const sqlite = async (dbStorage: DBStorage) => ({
  dbStorage,
  table: (await import("./sqljs/src/db/schema")).todos as never,
});

export default defineDemo({
  // All four use the key "my-app", as the guide does, so only one may be open.
  fresh: true,
  tabs: [
    tab("sql.js", "Add a todo, then reload. It is saved in IndexedDB.", async () =>
      sqlite((await import("./sqljs/src/db/storage")).dbStorage),
    ),
    tab("SQLite WASM", "Add a todo, then reload. It is saved in the browser's private file system.", async () =>
      sqlite((await import("./sqlite-wasm/src/db/storage")).dbStorage),
    ),
    tab("wa-sqlite", "Add a todo, then reload. It is saved in the browser's private file system.", async () =>
      sqlite((await import("./wa-sqlite/src/db/storage")).dbStorage),
    ),
    tab("PGlite", "This is Postgres. It is the largest download, so the first start takes longer.", async () => ({
      dbStorage: (await import("./pglite/src/db/storage")).dbStorage,
      table: (await import("./pglite/src/db/schema")).todos as never,
    })),
  ],
});
