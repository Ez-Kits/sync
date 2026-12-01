/**
 * The typed TypeScript layer over the WebAssembly core. Every type the app sees is written
 * here by hand, so inference works as in today's `@ez-kits/sync-client-core`; the WASM module
 * underneath is an untyped implementation detail.
 */
import { initSync, WasmSyncEngine } from "../pkg/ezsync_wasm.js";

// --- What the app declares ---

export interface Collection<T extends object, K extends keyof T & string> {
  /** The collection's name, which is also its table's name. */
  readonly name: string;
  readonly primaryKey: K;
  /** The columns synced, primary key included. */
  readonly columns: readonly (keyof T & string)[];
  /** Type-only: carries the row type. */
  readonly __row?: T;
}

/** `defineCollection<Todo>()({ name: "todos", primaryKey: "id", columns: [...] })` */
export function defineCollection<T extends object>() {
  return <const K extends keyof T & string>(definition: {
    name: string;
    primaryKey: K;
    columns: readonly (keyof T & string)[];
  }): Collection<T, K> => definition;
}

type AnyCollection = Collection<any, any>;
export type RowOf<C> = C extends Collection<infer T, any> ? T : never;
export type KeyOf<C> = C extends Collection<any, infer K> ? K : never;

export interface CollectionWriter<T, K extends keyof T> {
  insert(row: T): void;
  update(id: T[K], patch: Partial<Omit<T, K>>): void;
  delete(id: T[K]): void;
}

export interface CollectionApi<T, K extends keyof T> {
  insert(row: T): Promise<void>;
  update(id: T[K], patch: Partial<Omit<T, K>>): Promise<void>;
  delete(id: T[K]): Promise<void>;
  all(): Promise<T[]>;
}

export interface SyncReport {
  pulled: number;
  pushed: number;
  conflicts: number;
}

export interface SyncClient<C extends Record<string, AnyCollection>> {
  collections: { [N in keyof C]: CollectionApi<RowOf<C[N]>, KeyOf<C[N]>> };
  /** Writes made through `tx` and their outbox events commit together, or none do. */
  transaction(
    fn: (tx: { [N in keyof C]: CollectionWriter<RowOf<C[N]>, KeyOf<C[N]>> }) => void,
  ): Promise<void>;
  sync(): Promise<SyncReport>;
  pendingCount(): Promise<number>;
}

// --- What the host provides (today's DBStorage and SyncAdapter play these roles) ---

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
}

export interface StorageTransaction {
  exec(sql: string, params: unknown[]): Promise<QueryResult>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export interface EngineStorage {
  readonly dialect: "sqlite" | "postgres";
  begin(): Promise<StorageTransaction>;
}

export interface EngineTransport {
  push(request: unknown): Promise<unknown>;
  pull(request: unknown): Promise<unknown>;
}

export class SyncError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

function wrapError(error: unknown): never {
  const e = error as { message?: string; code?: string };
  throw new SyncError(e.message ?? String(error), e.code ?? "unknown");
}

type Mutation =
  | [string, { type: "create"; data: object }]
  | [string, { type: "update"; id: unknown; data: object }]
  | [string, { type: "delete"; id: unknown }];

export async function createSyncClient<const C extends Record<string, AnyCollection>>(options: {
  collections: C;
  storage: EngineStorage;
  transport: EngineTransport;
  /** The `.wasm` bytes (in a browser, the bundler's URL fetched once). */
  wasm: BufferSource;
}): Promise<SyncClient<C>> {
  initSync({ module: options.wasm });
  const host = {
    dialect: options.storage.dialect,
    begin: () => options.storage.begin(),
    push: (request: unknown) => options.transport.push(request),
    pull: (request: unknown) => options.transport.pull(request),
    now: () => Date.now(),
    randomId: () => crypto.randomUUID(),
  };
  const configs = Object.values(options.collections).map(({ name, primaryKey, columns }) => ({
    name,
    primaryKey,
    columns: [...columns],
  }));
  const engine = new WasmSyncEngine(host as never, configs);
  await engine.initialize().catch(wrapError);

  const write = (mutations: Mutation[]): Promise<void> => engine.write(mutations).catch(wrapError);
  const writer = (name: string, out: Mutation[]) => ({
    insert: (row: object) => void out.push([name, { type: "create", data: row }]),
    update: (id: unknown, patch: object) =>
      void out.push([name, { type: "update", id, data: patch }]),
    delete: (id: unknown) => void out.push([name, { type: "delete", id }]),
  });

  const collections = Object.fromEntries(
    Object.entries(options.collections).map(([key, c]) => {
      const one = (build: (w: ReturnType<typeof writer>) => void) => {
        const out: Mutation[] = [];
        build(writer(c.name, out));
        return write(out);
      };
      const api = {
        insert: (row: object) => one((w) => w.insert(row)),
        update: (id: unknown, patch: object) => one((w) => w.update(id, patch)),
        delete: (id: unknown) => one((w) => w.delete(id)),
        all: () => {
          const cols = c.columns.map((col) => `"${col}"`).join(", ");
          return engine
            .query(`SELECT ${cols} FROM "${c.name}" ORDER BY "${c.primaryKey}"`, [])
            .catch(wrapError);
        },
      };
      return [key, api];
    }),
  );

  return {
    collections: collections as unknown as SyncClient<C>["collections"],
    transaction: (fn) => {
      const out: Mutation[] = [];
      const tx = Object.fromEntries(
        Object.entries(options.collections).map(([key, c]) => [key, writer(c.name, out)]),
      );
      fn(tx as never);
      return write(out);
    },
    sync: () => engine.sync().catch(wrapError),
    pendingCount: () => engine.pendingCount().catch(wrapError),
  };
}
