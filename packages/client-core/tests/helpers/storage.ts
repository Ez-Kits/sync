import initSqlJs from "sql.js";
import { vi, type Mock } from "vite-plus/test";
import type { DBExecutor, DBQuery, DBRole, DBStorage } from "../../src/db-storage";
import { createLocalChangeStore } from "../../src/local-change-store/store";

const SQL = await initSqlJs();

/**
 * An in-memory SQLite database (sql.js) that the storages of one simulated database share.
 * A transaction holds it: statements sent outside wait until it ends.
 */
export interface TestDatabase extends DBExecutor {
  transaction<T>(fn: (tx: DBExecutor) => Promise<T>): Promise<T>;
}

export function testDatabase(): TestDatabase {
  const db = new SQL.Database();
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run);
    tail = result.catch(() => undefined);
    return result;
  };
  const execute = async ({ sql, params, method, rowMode }: DBQuery) => {
    const statement = db.prepare(sql, params as never);
    try {
      const rows: unknown[] = [];
      while (statement.step()) {
        rows.push(rowMode === "object" ? statement.getAsObject() : statement.get());
        if (method === "get") break;
      }
      return { rows: method === "run" ? [] : rows };
    } finally {
      statement.free();
    }
  };
  return {
    exec: (query) => exclusive(() => execute(query)),
    transaction: (fn) =>
      exclusive(async () => {
        db.run("BEGIN");
        try {
          const result = await fn({ exec: execute });
          db.run("COMMIT");
          return result;
        } catch (error) {
          db.run("ROLLBACK");
          throw error;
        }
      }),
  };
}

export const collection = { name: "todos", adapterConfig: {}, primaryField: "id" };

/** In-memory rows shared by every adapter built on the same engine. */
export function createEngine() {
  return new Map<string, Record<string, unknown>>();
}

export type FakeDBStorage = DBStorage & {
  exec: DBStorage["exec"] & Mock<DBStorage["exec"]>;
  transaction: DBStorage["transaction"] &
    Mock<(fn: (tx: DBExecutor) => Promise<unknown>) => Promise<unknown>>;
  role: DBRole;
  close: ReturnType<typeof vi.fn>;
  /** Set with `destroyable`. */
  destroy?: ReturnType<typeof vi.fn>;
  setRole(role: DBRole): void;
  invalidate(): void;
  fail(error: unknown): void;
  /** With `destroyable`: another context deleted the database. */
  destroyRemotely(): void;
};

/** A DBStorage whose role, invalidations and errors the test drives. */
export function fakeDBStorage(
  options: {
    role?: DBRole;
    key?: string;
    ready?: Promise<void>;
    destroyable?: boolean;
    /** Shared by the storages of one database; a new one by default. */
    database?: TestDatabase;
  } = {},
): FakeDBStorage {
  const database = options.database ?? testDatabase();
  const destroyedListeners = new Set<() => void>();
  const notifyDestroyed = () => {
    for (const listener of destroyedListeners) listener();
  };
  const roleListeners = new Set<(role: DBRole) => void>();
  const invalidateListeners = new Set<() => void>();
  const errorListeners = new Set<(error: unknown) => void>();
  const storage: FakeDBStorage = {
    dialect: "sqlite",
    key: options.key ?? "default",
    ready: options.ready ?? Promise.resolve(),
    role: options.role ?? "leader",
    exec: vi.fn((query: DBQuery) => database.exec(query)),
    transaction: vi.fn((fn: (tx: DBExecutor) => Promise<unknown>) =>
      database.transaction(fn),
    ) as FakeDBStorage["transaction"],
    onRoleChange: (listener) => {
      roleListeners.add(listener);
      return () => roleListeners.delete(listener);
    },
    onInvalidate: (listener) => {
      invalidateListeners.add(listener);
      return () => invalidateListeners.delete(listener);
    },
    onError: (listener) => {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    close: vi.fn(async () => {}),
    setRole(role) {
      storage.role = role;
      for (const listener of roleListeners) listener(role);
    },
    invalidate() {
      for (const listener of invalidateListeners) listener();
    },
    fail(error) {
      for (const listener of errorListeners) listener(error);
    },
    destroyRemotely: notifyDestroyed,
  };
  if (options.destroyable) {
    storage.destroy = vi.fn(async () => notifyDestroyed());
    storage.onDestroyed = (listener) => {
      destroyedListeners.add(listener);
      return () => destroyedListeners.delete(listener);
    };
  }
  return storage;
}

/**
 * Storages of several simulated tabs: the first joined leads; closing the leader
 * promotes the next one and invalidates the rest, like the worker election does.
 */
export function storageGroup(store = atomicMemoryStore()) {
  const members: FakeDBStorage[] = [];
  return {
    members,
    /** The outbox every member's client writes. */
    store,
    join(): FakeDBStorage {
      const storage = fakeDBStorage({
        role: members.length === 0 ? "leader" : "follower",
        database: store.database,
      });
      members.push(storage);
      storage.close.mockImplementation(async () => {
        const index = members.indexOf(storage);
        if (index < 0) return;
        members.splice(index, 1);
        if (storage.role !== "leader" || members.length === 0) return;
        members[0]!.setRole("leader");
        for (const member of members) member.invalidate();
      });
      return storage;
    },
  };
}

/**
 * A test adapter over in-memory rows. Its outbox is `store`'s database: the sync client keeps
 * it there through `dbStorage`, and tests read it through `db.localChangeStore`.
 */
export function makeDb(
  rows = createEngine(),
  store: TestStore = atomicMemoryStore(),
  dbStorage: DBStorage = fakeDBStorage({ database: store.database }),
) {
  const db: any = {
    rows,
    dbStorage,
    localChangeStore: store,
    queryBuilder: { rows },
    querySchema: { todos: {} },
    insert: vi.fn(async (_n: string, row: { id: string }) => {
      if (rows.has(String(row.id))) throw new Error(`duplicate ${row.id}`);
      rows.set(String(row.id), row);
    }),
    update: vi.fn(async (_n: string, row: { id: string }) => {
      rows.set(String(row.id), { ...rows.get(String(row.id)), ...row });
    }),
    delete: vi.fn(async (_n: string, id: string) => {
      rows.delete(String(id));
    }),
    get: vi.fn(async (_n: string, id: string) => rows.get(String(id))),
    getMany: vi.fn(async () => [...rows.values()]),
    transaction: vi.fn(async (fn: (tx: any, context: any) => Promise<unknown>) =>
      fn(db, { operations: db, native: undefined, sql: dbStorage }),
    ),
  };
  db.commitLocalMutation = vi.fn(async ({ mutate, persistOutboxEvent }: any) => {
    const context = { operations: db, native: db, sql: dbStorage };
    await mutate(context);
    await persistOutboxEvent(context);
  });
  return db;
}

export type TestStore = ReturnType<typeof atomicMemoryStore>;

/**
 * The outbox of a new test database, as the sync client keeps it: read it to check what a
 * client wrote. Storages built with `database` share it.
 */
export function atomicMemoryStore(database = testDatabase()) {
  const store = createLocalChangeStore(fakeDBStorage({ database }));
  // Tables first, as the sync client creates them, so tests can use the store on its own.
  const created = store.initialize();
  const methods = Object.fromEntries(
    Object.entries(store).map(([name, method]) => [
      name,
      typeof method === "function"
        ? async (...args: unknown[]) => {
            await created;
            return (method as (...args: unknown[]) => unknown)(...args);
          }
        : method,
    ]),
  ) as typeof store;
  return { ...methods, database };
}

export function clientConfig(dbAdapter: unknown, extra: Record<string, unknown> = {}) {
  return {
    collections: [collection],
    dbAdapter,
    ...extra,
  } as any;
}

export const tick = async () => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

export async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) await tick();
}
