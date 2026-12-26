import { createSyncClient } from "@ez-kits/sync-client-core";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { defineDemo } from "ez-demo";
import { runTests } from "vitest";
import { newTodo } from "~/todos";
import openHere from "./createlocaldbstorage/src/example";
import { todosCollection } from "./shared/src/setup";

/** In Node.js, sql.js reads this file from disk. Here it asks the page for it. */
function findSqlJs() {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    real(/sql-wasm[\w-]*\.wasm$/.test(String(input)) ? wasmUrl : input, init);
}

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "A unit test",
      hint: "Runs the guide's test. The page takes the place of Node.js and Vitest.",
      async run(stage) {
        findSqlJs();
        await import("./a-unit-test/src/todos.test");
        const results = stage.list("Tests");
        stage.button("Run the test", async () => {
          results.show(
            (await runTests()).map(({ name, error }) =>
              error ? `Failed: ${name}. ${(error as Error).message}` : `Passed: ${name}`,
            ),
          );
        });
      },
    },
    {
      title: "Without a worker",
      hint: "This database runs in the page itself, as it would in a script.",
      async run(stage) {
        findSqlJs();
        const { dbStorage } = await openHere();
        const collections = [todosCollection];
        const client = createSyncClient({
          collections,
          dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections }),
        });
        stage.button("Insert and count", async () => {
          await client.collections.todos.insert(newTodo());
          const { length } = await client.collections.todos.getMany();
          stage.say(length === 1 ? "1 row" : `${length} rows`);
        });
      },
    },
  ],
});
