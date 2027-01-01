import type { DBExecutor } from "@ez-kits/sync-client-core";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import { defineDemo } from "ez-demo";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { dbStorage } from "./storage";
import { migrate } from "./write-migrations-that-can-run-many-times/src/db/migrations";

async function describe(db: DBExecutor) {
  const read = async (sql: string) =>
    (await db.exec({ sql, params: [], method: "all" })).rows as unknown[][];
  const [[version] = []] = await read("PRAGMA user_version");
  const columns = await read("PRAGMA table_info(todos)");
  return [`Version ${version}`, ...columns.map((column) => `${column[1]}, ${column[2]}`)];
}

export default defineDemo({
  tabs: [
    {
      title: "In the worker",
      hint: "The guide's worker opened the database and ran the migrations. This is the table they made.",
      async run(stage) {
        const table = stage.list("todos");
        await dbStorage.ready;
        table.show(await describe(dbStorage));
      },
    },
    {
      title: "Run them again",
      hint: "A migration runs again on every visit. Nothing changes the second time.",
      async run(stage) {
        let times = 0;
        const db = await openSqlJsEngine({ wasmUrl });
        const table = stage.list("todos", "No table yet");
        stage.button("Run the migrations", async () => {
          await migrate(db);
          table.show(await describe(db));
          stage.say(`Ran ${++times === 1 ? "once" : `${times} times`}`);
        });
        return () => db.close();
      },
    },
  ],
});
