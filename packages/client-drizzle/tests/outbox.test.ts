import {
  createLocalDBStorage,
  createSyncClient,
  TransactionClosedError,
  type SyncStatusEvent,
} from "@ez-kits/sync-client-core";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { expect, test, vi } from "vite-plus/test";
import { defineDrizzleCollection } from "../src/collection";
import { createDrizzleSqliteDBAdapter } from "../src/sqlite";
import { failAfterWriting, pendingEvents } from "./helpers/outbox";

const run = (sql: string) => ({ sql, params: [], method: "run" as const });
const sqliteTodos = sqliteTable("todos", { id: text("id").primaryKey(), title: text("title") });

/** A sync client over the sql.js adapter, with a scripted provider. */
function syncSetup(options: {
  transactionTimeoutMs?: number;
  resolveConflict?: (input: { remote: unknown; local: unknown }) => "remote" | "local";
}) {
  const dbStorage = createLocalDBStorage({
    dialect: "sqlite",
    transactionTimeoutMs: options.transactionTimeoutMs,
    open: async () => {
      const engine = await openSqlJsEngine();
      await engine.exec(run("CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT);"));
      return engine;
    },
  });
  const collection = defineDrizzleCollection({ name: "todos", table: sqliteTodos });
  const adapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [collection] });
  const errors: unknown[] = [];
  const committed = vi.fn();
  let pullOptions: any;
  const push = vi.fn(async ({ events, commitChanges }: any) => {
    await commitChanges({ events });
  });
  const client = createSyncClient({
    collections: [collection],
    dbAdapter: adapter,
    resolveConflict: options.resolveConflict,
    onSyncStatus: (status: SyncStatusEvent) => {
      if (status.status === "error") errors.push(status.error);
    },
    syncAdapter: {
      push,
      pull: (pull: any) => {
        pullOptions = pull;
      },
    },
  } as never) as any;
  client.subscribe(committed, { stream: "remote" });
  return { dbStorage, adapter, client, errors, committed, push, pull: () => pullOptions };
}

test("a failure part way through an acknowledgement leaves the outbox as it was", async () => {
  const { dbStorage, client, errors, push } = syncSetup({});
  await client.collections.todos.insert({ id: "a", title: "one" });
  await client.collections.todos.update({ id: "a", title: "two" });
  // The acknowledgement deletes the events, then fails before it commits.
  failAfterWriting(dbStorage, "ez_sync_events", new Error("disk full"));
  client.startSync();
  await vi.waitFor(() => expect(errors).toHaveLength(1));
  client.stopSync();
  expect(push).toHaveBeenCalled();
  expect((errors[0] as Error).message).toBe("disk full");
  // The whole acknowledgement rolled back: the events will be pushed again.
  expect((await pendingEvents(dbStorage)).map(({ type }) => type)).toEqual(["create", "update"]);
  await client.dispose();
  await dbStorage.close();
});

test("a pull with a conflict resolver and pending local events commits without a timeout", async () => {
  const resolveConflict = vi.fn(() => "remote" as const);
  const { dbStorage, adapter, client, errors, committed, push, pull } = syncSetup({
    transactionTimeoutMs: 300,
    resolveConflict,
  });
  // Keep the local event pending: the provider never acknowledges.
  push.mockImplementation(() => new Promise(() => {}));
  await client.collections.todos.insert({ id: "a", title: "local" });
  client.startSync();
  await vi.waitFor(() => expect(pull()).toBeDefined());
  const started = Date.now();
  pull().commitChanges({
    changes: [
      { type: "update", collection: "todos", data: { id: "a", title: "remote" } },
      { type: "create", collection: "todos", data: { id: "b", title: "clean" } },
    ],
    checkpoint: {},
  });
  await vi.waitFor(() => expect(committed).toHaveBeenCalledOnce(), { timeout: 2_000 });
  // Well under the 300 ms timeout: nothing waited for the transaction it ran in.
  expect(Date.now() - started).toBeLessThan(300);
  expect(errors.some((error) => error instanceof TransactionClosedError)).toBe(false);
  expect(errors).toEqual([]);
  // Only the record with local changes went to the resolver, with its local row.
  expect(resolveConflict).toHaveBeenCalledExactlyOnceWith({
    remote: { type: "update", collection: "todos", data: { id: "a", title: "remote" } },
    local: { id: "a", title: "local" },
  });
  expect(await adapter.getMany("todos")).toEqual([
    { id: "a", title: "remote" },
    { id: "b", title: "clean" },
  ]);
  client.stopSync();
  await client.dispose();
  await dbStorage.close();
});
