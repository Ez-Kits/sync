import { createLocalDBStorage } from "@ez-kits/sync-client-core";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import { vi } from "vite-plus/test";

export const todoCollection = { name: "todos", adapterConfig: {}, primaryField: "id" };
export const tagCollection = { ...todoCollection, name: "tags" };

/** A DB adapter that stores no rows; the outbox is real. */
export function createDB() {
  const db = {
    dbStorage: createLocalDBStorage({ dialect: "sqlite", open: () => openSqlJsEngine() }),
    queryBuilder: {},
    querySchema: { todos: {} },
    insert: async () => {},
    update: async () => {},
    delete: async () => {},
    get: async () => undefined,
    getMany: async () => [],
    transaction: async (fn: (tx: any) => Promise<unknown>) => fn(db),
    commitLocalMutation: async ({ mutate, persistOutboxEvent }: any) => {
      const context = { operations: db, native: db, sql: db.dbStorage };
      await mutate(context);
      await persistOutboxEvent(context);
    },
  };
  return db;
}

export const config = (extra: object = {}) =>
  ({ collections: [todoCollection], dbAdapter: createDB(), ...extra }) as never;

/** A backend that never confirms a write, and whose pulls the test drives. */
export function manualBackend() {
  const streams: any[] = [];
  const syncAdapter = {
    push: () => new Promise(() => {}),
    pull: (options: any) => {
      streams.push(options);
      return () => {};
    },
  };
  return { streams, syncAdapter };
}

/** Configs of a scoped client, with the database of each scope and a spy on its `close`. */
export function scopedConfigs(
  prepare: (scope: string, db: ReturnType<typeof createDB>) => void = () => {},
) {
  const closed: string[] = [];
  const createConfig = vi.fn((scope: string) => {
    const db = createDB();
    const close = db.dbStorage.close.bind(db.dbStorage);
    db.dbStorage.close = async () => {
      closed.push(scope);
      await close();
    };
    prepare(scope, db);
    return { collections: [todoCollection], dbAdapter: db } as never;
  });
  return { closed, createConfig };
}

/** Replaces when the database of a config is ready. */
export function setReady(db: ReturnType<typeof createDB>, ready: Promise<void>) {
  ready.catch(() => undefined);
  Object.defineProperty(db.dbStorage, "ready", { value: ready });
}
