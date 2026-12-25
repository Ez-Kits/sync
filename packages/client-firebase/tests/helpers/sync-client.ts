import { createLocalDBStorage, createSyncClient } from "@ez-kits/sync-client-core";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";

type Row = Record<string, unknown>;

/**
 * A sync client on one `todos` collection keyed by `id`: rows in memory, the outbox and sync
 * state in an in-memory sql.js database. `pending()` is the outbox size as last reported.
 */
export function createTodosClient(options: {
  syncAdapter: unknown;
  resolveConflict?: unknown;
  onPushRejected?: (rejection: any) => void;
}) {
  const rows = new Map<string, Row>();
  const keyOf = (id: unknown) => String(id);
  const operations = {
    insert: async (_name: string, row: Row) => void rows.set(keyOf(row.id), row),
    update: async (_name: string, row: Row) =>
      void rows.set(keyOf(row.id), { ...rows.get(keyOf(row.id)), ...row }),
    delete: async (_name: string, id: unknown) => void rows.delete(keyOf(id)),
    get: async (_name: string, id: unknown) => rows.get(keyOf(id)),
    getOptional: async (_name: string, id: unknown) => rows.get(keyOf(id)),
    getMany: async () => [...rows.values()],
  };
  const dbStorage = createLocalDBStorage({ dialect: "sqlite", open: () => openSqlJsEngine() });
  const inTransaction = (fn: (tx: any, context: any) => Promise<unknown>) =>
    dbStorage.transaction((sql) => fn(operations, { operations, native: sql, sql }));
  const dbAdapter = {
    ...operations,
    dbStorage,
    queryBuilder: {},
    querySchema: { todos: {} },
    transaction: inTransaction,
    commitLocalMutation: ({ mutate, persistOutboxEvent }: any) =>
      inTransaction(async (_operations, context) => {
        await mutate(context);
        await persistOutboxEvent(context);
      }),
  };
  const client = createSyncClient({
    collections: [{ name: "todos", adapterConfig: {}, primaryField: "id" }],
    dbAdapter,
    ...options,
  } as never) as any;
  let pending = 0;
  client.subscribePendingWrites(({ total }: { total: number }) => (pending = total));
  const applied: unknown[] = [];
  client.subscribe((events: unknown[]) => applied.push(...events), { stream: "remote" });
  return {
    client,
    rows,
    applied,
    pending: () => pending,
    /** A local write through the client. */
    async write(type: "create" | "update" | "delete", id: string, data: object = {}) {
      const todos = client.collections.todos;
      if (type === "delete") await todos.delete(id);
      else if (type === "create") await todos.insert({ id, ...data });
      else await todos.update({ id, ...data });
    },
  };
}
