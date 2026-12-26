import { vi } from "vite-plus/test";
import { ChangeBus } from "../../src/change-bus";
import type { DBExecutor, DBQuery } from "../../src/db-storage";
import type { StoredChangeBusEvent } from "../../src/local-change-store";
import { createLocalChangeStore } from "../../src/local-change-store/store";
import { SyncHandler } from "../../src/sync-handler/sync-handler";
import { loadCore } from "../../src/wasm";
import { testDatabase } from "./storage";

await loadCore();

export type Row = { id: number; title: string };
export type Scope = "global" | "collection";

export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
export const settle = async () => {
  for (let i = 0; i < 4; i += 1) await tick();
};

/** Checkpoints stored as they are: the tests use strings. */
const asIs = {
  serialize: (value: unknown) => String(value),
  deserialize: (value: string) => value,
};

/**
 * A sync handler on the core, over an in-memory table, with the outbox and sync state in a
 * sql.js database. The adapter records every pull stream it opens; pushes acknowledge what
 * they send, after `pushGate` when one is set.
 */
export function fixture(scope: Scope, overrides: Record<string, unknown> = {}) {
  const rows = new Map<string, Row>();
  const database = testDatabase();
  const dbStorage = {
    dialect: "sqlite",
    exec: (query: DBQuery) => database.exec(query),
    transaction: <T>(fn: (tx: DBExecutor) => Promise<T>) => database.transaction(fn),
  };
  const db = {
    dbStorage,
    insert: vi.fn(async (_name: string, row: Row) => {
      rows.set(String(row.id), row);
    }),
    update: vi.fn(async (_name: string, row: Row) => {
      rows.set(String(row.id), { ...rows.get(String(row.id))!, ...row });
    }),
    delete: vi.fn(async (_name: string, id: number) => {
      rows.delete(String(id));
    }),
    get: vi.fn(async (_name: string, id: number) => rows.get(String(id))),
    getOptional: vi.fn(async (_name: string, id: number) => rows.get(String(id))),
    getMany: vi.fn(async () => [...rows.values()]),
    transaction: vi.fn(async (fn: (tx: any, context: any) => Promise<unknown>) =>
      database.transaction((sql) => fn(db, { operations: db, native: sql, sql })),
    ),
  };
  const store = createLocalChangeStore(dbStorage as never);
  const ready = store.initialize();
  const streams: Array<{ options: any; cleanup: ReturnType<typeof vi.fn> }> = [];
  const pushed: any[][] = [];
  let pushGate: Promise<void> | undefined;
  const adapter = {
    pull: vi.fn((options: any) => {
      const cleanup = vi.fn();
      streams.push({ options, cleanup });
      return cleanup;
    }),
    push: vi.fn(async ({ events, commitChanges }: any) => {
      pushed.push(events);
      const gate = pushGate;
      if (gate) await gate;
      await commitChanges({ events });
    }),
  };
  const changeBus = new ChangeBus<any>();
  const published: any[][] = [];
  changeBus.subscribe((events: any[]) => published.push(events), { stream: "remote" });
  const onSyncError = vi.fn();
  const onRemoteChangesCommitted = vi.fn();
  const config = {
    collections: [
      {
        name: "todos",
        adapterConfig: {},
        primaryField: "id",
        syncAdapter: scope === "collection" ? adapter : undefined,
      },
    ],
    syncAdapter: scope === "global" ? adapter : undefined,
    db,
    changeBus,
    checkpointSerializer: () => asIs,
    onSyncError,
    onRemoteChangesCommitted,
    ...overrides,
  };
  // Created on first use, so a test can still change the adapter before.
  let current: SyncHandler<any, any, any> | undefined;
  const handlerOf = () => (current ??= new SyncHandler<any, any, any>(config as never));
  return {
    rows,
    db,
    store,
    ready,
    streams,
    pushed,
    adapter,
    changeBus,
    published,
    onSyncError,
    onRemoteChangesCommitted,
    get handler() {
      return handlerOf();
    },
    checkpoint: async () => {
      await ready;
      return store.getCheckpoint("todos");
    },
    setCheckpoint: async (checkpoint: string) => {
      await ready;
      await store.saveCheckpoint("todos", checkpoint);
    },
    holdPushes() {
      let release!: () => void;
      pushGate = new Promise<void>((resolve) => (release = resolve));
      return () => {
        pushGate = undefined;
        release();
      };
    },
    async start() {
      await ready;
      if (scope === "global") handlerOf().startAll();
      else handlerOf().startCollectionSync("todos");
    },
    stop() {
      if (scope === "global") handlerOf().stopAll();
      else handlerOf().stopCollectionSync("todos");
    },
    /** Push outbox events written by `writeLocally`, as another tab's writes are announced. */
    notifyOutboxChanged() {
      handlerOf().notifyOutboxChanged(["todos"]);
    },
    retryRejectedPushes() {
      handlerOf().retryRejectedPushes();
    },
    /** Replace the handler with a new one over the same rows and store, as a reload does. */
    reload() {
      current?.dispose();
      current = undefined;
    },
    dispose() {
      current?.dispose();
    },
    /** A committed local write: the row and its outbox event. */
    async writeLocally(event: StoredChangeBusEvent) {
      await ready;
      if (event.type === "delete") rows.delete(event.recordId);
      else rows.set(event.recordId, event.data as Row);
      await store.appendEvents([event]);
    },
  };
}
