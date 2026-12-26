import { createSyncClient, type SyncAdapterFor } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createElectronDBStorage } from "@ez-kits/sync-client-storage-electron";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { TestPage } from "../types.ts";

const todos = sqliteTable("todos", { id: text().primaryKey(), title: text().notNull() });
const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });
const collections = [todosCollection] as const;

const pushed: string[] = [];
let titles: string[] = [];
let error: string | undefined;

/** A backend that accepts every write. */
const syncAdapter: SyncAdapterFor<typeof collections> = {
  collections: ["todos"],
  async push({ events, commitChanges }) {
    for (const event of events) if (event.type === "create") pushed.push(event.data.title);
    await commitChanges({ events });
  },
  pull: ({ onCaughtUp }) => {
    onCaughtUp?.();
    return () => {};
  },
};

const dbStorage = createElectronDBStorage({ key: "todos" });
dbStorage.onError((reason) => (error = String(reason)));
const client = createSyncClient({
  collections,
  syncAdapter,
  dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections }),
});

client.startSync();
client.liveQuery({
  collections: ["todos"],
  query: (db) => db.select().from(todos).orderBy(todos.title),
  onData: (rows) => (titles = rows.map((row) => row.title)),
});

const page: TestPage = {
  add: async (title) => {
    await client.collections.todos.insert({ id: title, title });
  },
  leaveTransactionOpen: () =>
    new Promise((resolve) => {
      void dbStorage.transaction(async (tx) => {
        const sql = "INSERT INTO todos (id, title) VALUES ('lost', 'lost')";
        await tx.exec({ sql, params: [], method: "run" });
        resolve();
        await new Promise(() => {});
      });
    }),
  destroy: () => client.destroy(),
  state: async () => {
    // Without a database there are none to count.
    const { total: pending } = await client.getPendingWrites().catch(() => ({ total: 0 }));
    return { role: dbStorage.role, titles, pushed, pending, error };
  },
};
Object.assign(window, { page });
