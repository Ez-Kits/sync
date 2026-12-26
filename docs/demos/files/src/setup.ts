/** What every demo needs around the guide's code. The tables are the guide's. */
import { createLocalDBStorage, type DBExecutor } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { migrate } from "./db/migrations";
import { todos } from "./db/schema";

export { todos };
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

export function openStorage(prepare: (db: DBExecutor) => Promise<void> = migrate) {
  return createLocalDBStorage({
    dialect: "sqlite",
    key: crypto.randomUUID(),
    async open() {
      const engine = await openSqlJsEngine({ wasmUrl });
      await prepare(engine);
      return engine;
    },
    destroy() {},
  });
}

export const openAdapter = (dbStorage = openStorage()) =>
  createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });
