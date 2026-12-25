import { readFileSync } from "node:fs";
import { createLocalDBStorage, createSyncClient } from "@ez-kits/sync-client-core";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import initSqlJs from "sql.js";
import { expect, test, vi } from "vite-plus/test";
import { defineDrizzleCollection } from "../src/collection";
import { createDrizzleSqliteDBAdapter } from "../src/sqlite";
import { pendingEvents } from "./helpers/outbox";

// Written by release 0.4.1 with scripts/fixtures/release-database.mjs: todos r1 and r2 pulled
// at checkpoint "page-1", then three writes left in the outbox: create l1, update r1, delete r2.
const fixture = readFileSync(new URL("fixtures/release-0.4.1.sqlite", import.meta.url));

const todos = sqliteTable("todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  done: integer().notNull(),
});

/** sql.js whose `new Database()` opens a copy of the fixture. */
async function sqlJsWithFixture() {
  const SQL = await initSqlJs();
  class Database extends SQL.Database {
    constructor() {
      super(new Uint8Array(fixture));
    }
  }
  return { ...SQL, Database } as typeof SQL;
}

test("a database written by release 0.4.1 opens and syncs", async () => {
  const sqlJs = await sqlJsWithFixture();
  const dbStorage = createLocalDBStorage({
    dialect: "sqlite",
    open: () => openSqlJsEngine({ sqlJs }),
  });
  const collection = defineDrizzleCollection({ name: "todos", table: todos });
  const pulls: { checkpoint: unknown }[] = [];
  const pushed: unknown[] = [];
  const client = createSyncClient({
    collections: [collection],
    dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections: [collection] }),
    syncAdapter: {
      pull: ({ checkpoint, commitChanges, onCaughtUp }: any) => {
        pulls.push({ checkpoint: checkpoint?.todos });
        void Promise.resolve()
          .then(() =>
            commitChanges({
              changes: [
                {
                  type: "update",
                  collection: "todos",
                  data: { id: "r3", title: "three", done: 0 },
                },
              ],
              checkpoint: { todos: "page-2" },
            }),
          )
          .then(() => onCaughtUp?.());
        return () => {};
      },
      push: async ({ events, commitChanges }: any) => {
        pushed.push(...events.map((event: any) => [event.type, event.data?.id ?? event.id]));
        await commitChanges({ events });
      },
    },
  } as never) as any;

  // The rows and the outbox are read as the release left them.
  expect(await client.collections.todos.getMany()).toEqual([
    { id: "r1", title: "edited", done: 1 },
    { id: "l1", title: "local", done: 0 },
  ]);
  expect((await pendingEvents(dbStorage)).map(({ type, recordId }) => [type, recordId])).toEqual([
    ["create", "l1"],
    ["update", "r1"],
    ["delete", "r2"],
  ]);

  // Sync goes on from the saved checkpoint and pushes the pending writes in order.
  client.startSync();
  await client.waitForPulled();
  expect(pulls).toEqual([{ checkpoint: "page-1" }]);
  await vi.waitFor(async () => expect(await pendingEvents(dbStorage)).toEqual([]));
  expect(pushed.map((entry: any) => entry[0])).toEqual(["create", "update", "delete"]);
  expect(
    (await client.collections.todos.getMany()).map(({ id }: { id: string }) => id).sort(),
  ).toEqual(["l1", "r1", "r3"]);

  await client.dispose();
  await dbStorage.close();
});
