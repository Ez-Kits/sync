/**
 * The browser-side todo client: the same Rust core as the native example, loaded as WASM
 * behind the typed TypeScript API. Runs in Node here so the demo can script it; the code path
 * (WASM module, typed wrapper, sql.js or PGlite) is the one a browser runs.
 *
 *   node client/todo.ts <sqlite|postgres> <data path> <server url> add <id> <title>
 *   ... list | done <id> | rename <id> <title> | delete <id> | sync
 */
import { readFileSync } from "node:fs";
import { createSyncClient, defineCollection } from "./ezsync.ts";
import { pgliteStorage, sqlJsStorage } from "./storage.ts";
import { httpTransport } from "./transport.ts";

interface Todo {
  id: string;
  title: string;
  status: "open" | "done";
}

const todos = defineCollection<Todo>()({
  name: "todos",
  primaryKey: "id",
  columns: ["id", "title", "status"],
});
const schema =
  "CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL)";

const [engine, dataPath, server, command, ...rest] = process.argv.slice(2);
const tag = `[web/${engine}]`;
const storage =
  engine === "postgres"
    ? await pgliteStorage(dataPath, schema)
    : await sqlJsStorage(dataPath, schema);
const client = await createSyncClient({
  collections: { todos },
  storage,
  transport: httpTransport(server),
  wasm: readFileSync(new URL("../pkg/ezsync_wasm_bg.wasm", import.meta.url)),
});

switch (command) {
  case "add":
    await client.collections.todos.insert({ id: rest[0], title: rest[1], status: "open" });
    break;
  case "done":
    await client.collections.todos.update(rest[0], { status: "done" });
    break;
  case "rename":
    await client.collections.todos.update(rest[0], { title: rest[1] });
    break;
  case "delete":
    await client.collections.todos.delete(rest[0]);
    break;
  case "sync": {
    const report = await client.sync();
    console.log(
      `${tag} synced: pulled ${report.pulled}, pushed ${report.pushed}, conflicts ${report.conflicts}`,
    );
    break;
  }
}
for (const todo of await client.collections.todos.all()) {
  console.log(`${tag}   ${todo.id.padEnd(6)} ${todo.status.padEnd(5)} ${todo.title}`);
}
console.log(`${tag}   pending writes: ${await client.pendingCount()}`);
process.exit(0);
