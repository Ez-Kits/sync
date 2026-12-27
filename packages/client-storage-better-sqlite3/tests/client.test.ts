import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSyncClient, type SyncAdapterFor } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createBetterSqlite3DBStorage, type BetterSqlite3DBStorageOptions } from "../src";

const todos = sqliteTable("todos", { id: text().primaryKey(), title: text().notNull() });
const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });
const collections = [todosCollection] as const;

let folder: string;
let filename: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ez-sync-"));
  filename = join(folder, "app.db");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function createClient(
  options: BetterSqlite3DBStorageOptions = {},
  syncAdapter?: SyncAdapterFor<typeof collections>,
) {
  const dbStorage = createBetterSqlite3DBStorage({
    key: crypto.randomUUID(),
    migrate: ({ database }) =>
      void database.exec(
        "CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, title TEXT NOT NULL)",
      ),
    ...options,
  });
  const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections });
  return createSyncClient({ collections, dbAdapter, syncAdapter });
}

test("a client syncs on a file, and reopens with its rows and an empty outbox", async () => {
  const pushed: string[] = [];
  const syncAdapter: SyncAdapterFor<typeof collections> = {
    collections: ["todos"],
    push: async ({ events, commitChanges }) => {
      pushed.push(...events.map(({ type }) => type));
      await commitChanges({ events });
    },
    pull: ({ commitChanges, onCaughtUp }) => {
      commitChanges({
        changes: [{ collection: "todos", type: "create", data: { id: "remote", title: "Pulled" } }],
        checkpoint: { todos: 1 },
      });
      onCaughtUp?.();
      return () => undefined;
    },
  };
  const client = createClient({ filename }, syncAdapter);
  client.startSync();
  await client.collections.todos.insert({ id: "local", title: "Written" });
  await client.collections.todos.update({ id: "local", title: "Edited" });
  await client.waitForPulled();
  await client.waitForPushed();
  expect(pushed).toEqual(["create", "update"]);
  await client.dispose();

  const reopened = createClient({ filename });
  expect(await reopened.collections.todos.getMany()).toEqual([
    { id: "local", title: "Edited" },
    { id: "remote", title: "Pulled" },
  ]);
  expect((await reopened.getPendingWrites()).total).toBe(0);
  await reopened.dispose({ deleteDatabase: true });
  expect(readdirSync(folder)).toEqual([]);
});

test("a failed transaction rolls back", async () => {
  const storage = createBetterSqlite3DBStorage();
  await storage.exec({ sql: "CREATE TABLE t (v TEXT)", params: [], method: "run" });
  await expect(
    storage.transaction(async (tx) => {
      await tx.exec({ sql: "INSERT INTO t VALUES (?)", params: ["dropped"], method: "run" });
      throw new Error("abort");
    }),
  ).rejects.toThrow("abort");
  expect((await storage.exec({ sql: "SELECT v FROM t", params: [], method: "all" })).rows).toEqual(
    [],
  );
  await storage.close();
});

test("a failed migration rejects and closes the file", async () => {
  const migrate = vi.fn<NonNullable<BetterSqlite3DBStorageOptions["migrate"]>>(() => {
    throw new Error("bad migration");
  });
  const storage = createBetterSqlite3DBStorage({ filename, migrate });
  await expect(storage.ready).rejects.toThrow("bad migration");
  expect(migrate.mock.calls[0]![0].database.open).toBe(false);
  await storage.close();
});
