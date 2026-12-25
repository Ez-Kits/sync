// Writes the sql.js database that an earlier release leaves behind, for the test that the
// current client opens and syncs it (packages/client-drizzle/tests/release-database.test.ts):
//
//   vp node scripts/fixtures/release-database.mjs <checkout of the release> <output file>
//
// Build the checkout's packages first (`vp run --filter './packages/*' build` there). The
// database holds two pulled todos with a checkpoint, and three local writes still pending.
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const out = resolve(process.argv[3]);
const require = createRequire(resolve(root, "packages/client-drizzle/package.json"));
const load = (name) => import(pathToFileURL(require.resolve(name)).href);

const core = await load("@ez-kits/sync-client-core");
const drizzle = await load("@ez-kits/sync-client-drizzle-adapter");
const { createDrizzleSqliteDBAdapter } = await load("@ez-kits/sync-client-drizzle-adapter/sqlite");
const { sqliteTable, text, integer } = await load("drizzle-orm/sqlite-core");
const { openSqlJsEngine } = await import(
  pathToFileURL(resolve(root, "packages/client-storage-sqljs/dist/worker.mjs")).href
);

const table = sqliteTable("todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  done: integer().notNull(),
});
let engine;
const dbStorage = core.createLocalDBStorage({
  dialect: "sqlite",
  key: "release-database",
  open: async () => {
    engine = await openSqlJsEngine();
    await engine.exec({
      sql: "CREATE TABLE todos (id text PRIMARY KEY, title text NOT NULL, done integer NOT NULL)",
      params: [],
      method: "run",
    });
    return engine;
  },
});
const collection = drizzle.defineDrizzleCollection({ name: "todos", table });
/** @type {Promise<void> | undefined} */
let pulled;
const client = core.createSyncClient({
  collections: [collection],
  dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections: [collection] }),
  syncAdapter: {
    pull: ({ commitChanges, onCaughtUp }) => {
      pulled = Promise.resolve()
        .then(() =>
          commitChanges({
            changes: [
              {
                type: "update",
                collection: "todos",
                data: { id: "r1", title: "remote one", done: 0 },
              },
              {
                type: "update",
                collection: "todos",
                data: { id: "r2", title: "remote two", done: 1 },
              },
            ],
            checkpoint: { todos: "page-1" },
          }),
        )
        .then(() => onCaughtUp?.());
      return () => {};
    },
    // Never acknowledged: the writes stay in the outbox.
    push: () => new Promise(() => {}),
  },
});
await client.collections.todos.getMany();
client.startSync();
await client.waitForPulled();
await pulled;
client.stopSync();
await client.collections.todos.insert({ id: "l1", title: "local", done: 0 });
await client.collections.todos.update({ id: "r1", title: "edited", done: 1 });
await client.collections.todos.delete("r2");
writeFileSync(out, engine.database.export());
console.log(`wrote ${out}`);
process.exit(0);
