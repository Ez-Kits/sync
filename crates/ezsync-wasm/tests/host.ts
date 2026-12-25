/**
 * A test host for the WASM engine: SQL on sql.js or PGlite, app rows in a table of the same
 * database (so rollbacks undo them), and a virtual clock that `idle` advances once nothing
 * is in flight.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import initSqlJs from "sql.js";

/** Where `./scripts/build-wasm.sh` writes the build. Loaded at run time, so type checks pass
 * without it. */
const build = join(import.meta.dirname, "../../../packages/client-core/wasm");

/** A pull stream's sink (`Sink` in `src/lib.rs`). */
export interface Sink {
  isActive(): boolean;
  commit(changesJson: string, checkpointsJson: string, preview: boolean): void;
  error(error: unknown): void;
  caughtUp(collections?: string[]): void;
  previewed(collection: string, hasData: boolean): void;
  count(collection: string, total: number): void;
}

/** The engine (`Engine` in `src/lib.rs`). */
export interface Engine {
  initialize(): Promise<void>;
  start(channel: number): void;
  stop(channel: number): void;
  notifyOutboxChanged(collections: string[]): void;
  retryRejected(): void;
  parkedIds(): string[];
  discard(eventId: string): Promise<void>;
  free(): void;
}

/** The `ez_sync_*` tables (`Store` in `src/lib.rs`); `sql` is the host or a transaction. */
export interface Store {
  initialize(sql: object): Promise<void>;
  appendPlan(count: number, newest: number): string;
  hasAppliedEvent(sql: object, eventId: string): Promise<boolean>;
  pendingEvents(sql: object, scopeJson?: string): Promise<string>;
  pendingKeys(sql: object): Promise<string>;
  deleteEvents(sql: object, ids: string[]): Promise<void>;
  checkpoint(sql: object, collection: string): Promise<string | undefined>;
  saveCheckpoint(sql: object, collection: string, checkpoint?: string): Promise<void>;
  skippedEvents(sql: object, scopeJson?: string): Promise<string>;
  upsertSkippedEvent(sql: object, entryJson: string): Promise<void>;
  removeSkippedEvents(sql: object, keysJson: string): Promise<void>;
  revision(sql: object, collection: string, recordId: string): Promise<number | undefined>;
  upsertRevision(sql: object, collection: string, recordId: string, rev: number): Promise<void>;
  removeRevisions(sql: object, collection: string): Promise<void>;
  free(): void;
}

interface Bindings {
  initSync(options: { module: Uint8Array }): void;
  Engine: new (host: object, configJson: string) => Engine;
  Store: new (dialect: Dialect) => Store;
}

const bindings = (await import(pathToFileURL(join(build, "ezsync_wasm.js")).href)) as Bindings;
bindings.initSync({ module: readFileSync(join(build, "ezsync_wasm_bg.wasm")) });

export const Engine = bindings.Engine;
export const Store = bindings.Store;

export type Dialect = "sqlite" | "postgres";
export type Row = Record<string, unknown>;

/** One SQL connection. `query` waits while a transaction holds the database. */
export interface Database {
  dialect: Dialect;
  query: (sql: string, params: unknown[]) => Promise<unknown[][]>;
  transaction: (run: (query: Database["query"]) => Promise<void>) => Promise<void>;
  close: () => Promise<void>;
}

/** A queue that lets one holder at a time through. */
function lock() {
  let tail = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

const SQL = await initSqlJs();

export function sqljs(): Database {
  const db = new SQL.Database();
  const exclusive = lock();
  const run = async (sql: string, params: unknown[]) => {
    const statement = db.prepare(sql);
    try {
      statement.bind(params as never);
      const rows: unknown[][] = [];
      while (statement.step()) rows.push(statement.get());
      return rows;
    } finally {
      statement.free();
    }
  };
  return {
    dialect: "sqlite",
    query: (sql, params) => exclusive(() => run(sql, params)),
    transaction: (body) =>
      exclusive(async () => {
        db.run("BEGIN");
        try {
          await body(run);
          db.run("COMMIT");
        } catch (error) {
          db.run("ROLLBACK");
          throw error;
        }
      }),
    close: async () => db.close(),
  };
}

export async function pglite(): Promise<Database> {
  const db = await PGlite.create();
  const run =
    (executor: Pick<PGlite, "query">) =>
    async (sql: string, params: unknown[]): Promise<unknown[][]> => {
      const result = await executor.query<unknown[]>(sql, params, { rowMode: "array" });
      return result.rows;
    };
  return {
    dialect: "postgres",
    query: run(db),
    transaction: async (body) => {
      await db.transaction((tx) => body(run(tx)));
    },
    close: () => db.close(),
  };
}

const json = (value: unknown) =>
  JSON.stringify(value, (_key, cell) => (typeof cell === "bigint" ? Number(cell) : cell));

/** A key as the app's row table stores it. */
export function keyString(key: unknown): string {
  return typeof key === "string" ? key : JSON.stringify(key);
}

export interface Callbacks {
  push?(
    events: Row[],
    clientId: string,
    ack: { acknowledge(events: Row[]): Promise<void> },
  ): Promise<string | undefined>;
  pull?(checkpoints: Record<string, string>, sink: Sink): void;
  resolve?(remote: Row, local: Row | undefined): unknown;
  pushRejected?(event: Row, error: Error): void;
  syncError?(error: Error): void;
}

/** The host object the engine runs on (see `crates/ezsync-wasm/src/lib.rs`). */
export class TestHost {
  /** Virtual milliseconds since the epoch. */
  clock = 1_000_000;
  /** Host calls that have not settled: `idle` waits for them. */
  private inflight = 0;
  private timers: Array<{ at: number; fire: () => void }> = [];
  readonly errors: string[] = [];
  canCommitNow = true;

  constructor(
    readonly db: Database,
    readonly callbacks: Callbacks = {},
  ) {}

  private track<T>(promise: Promise<T>): Promise<T> {
    this.inflight += 1;
    return promise.finally(() => {
      this.inflight -= 1;
    });
  }

  /** The app's rows, by key. */
  async rows(): Promise<Record<string, Row>> {
    const rows = await this.db.query("SELECT key, data FROM app_rows ORDER BY key", []);
    return Object.fromEntries(
      rows.map(([key, data]) => [key as string, JSON.parse(data as string)]),
    );
  }

  async setup(): Promise<void> {
    await this.db.query("CREATE TABLE app_rows (key TEXT PRIMARY KEY, data TEXT NOT NULL)", []);
  }

  private placeholders(sql: string) {
    return this.db.dialect === "postgres" ? sql : sql.replace(/\$(\d+)/g, "?$1");
  }

  async putRow(query: Database["query"], key: string, row: Row | undefined): Promise<void> {
    if (row === undefined) {
      await query(this.placeholders("DELETE FROM app_rows WHERE key = $1"), [key]);
    } else {
      await query(
        this.placeholders(
          "INSERT INTO app_rows (key, data) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET data = excluded.data",
        ),
        [key, JSON.stringify(row)],
      );
    }
  }

  async getRow(query: Database["query"], key: string): Promise<Row | undefined> {
    const rows = await query(this.placeholders("SELECT data FROM app_rows WHERE key = $1"), [key]);
    return rows[0] === undefined ? undefined : JSON.parse(rows[0][0] as string);
  }

  /** Let in-flight work settle, firing timers due within `budget` ms of virtual time. */
  async idle(budget = 1_000): Promise<void> {
    const until = this.clock + budget;
    for (;;) {
      let quiet = 0;
      while (quiet < 3) {
        await new Promise((resolve) => setImmediate(resolve));
        quiet = this.inflight === 0 ? quiet + 1 : 0;
      }
      this.timers.sort((a, b) => a.at - b.at);
      const next = this.timers[0];
      if (next === undefined || next.at > until) return;
      this.timers.shift();
      this.clock = Math.max(this.clock, next.at);
      next.fire();
    }
  }

  // The host interface.

  now(): number {
    return this.clock;
  }

  randomId(): string {
    return crypto.randomUUID();
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.timers.push({ at: this.clock + ms, fire: resolve }));
  }

  query(sql: string, params: string): Promise<string> {
    return this.track(this.db.query(sql, JSON.parse(params)).then(json));
  }

  transaction(run: (tx: unknown) => Promise<void>): Promise<void> {
    return this.track(
      this.db.transaction(async (query) => {
        await run({
          query: (sql: string, params: string) =>
            this.track(query(sql, JSON.parse(params)).then(json)),
          apply: (eventJson: string) => this.track(this.apply(query, JSON.parse(eventJson))),
          get: async (_collection: string, keyJson: string) => {
            const row = await this.track(this.getRow(query, keyString(JSON.parse(keyJson))));
            return row === undefined ? undefined : JSON.stringify(row);
          },
        });
      }),
    );
  }

  private async apply(query: Database["query"], event: Row): Promise<void> {
    if (event.type === "delete") return this.putRow(query, keyString(event.id), undefined);
    const data = event.data as Row;
    const key = keyString(data.id);
    const current = await this.getRow(query, key);
    await this.putRow(query, key, { ...current, ...data });
  }

  push(
    _channel: number,
    eventsJson: string,
    clientId: string,
    ack: { acknowledge(json: string): Promise<void>; free(): void },
  ) {
    const handle = {
      acknowledge: (events: Row[]) => this.track(ack.acknowledge(JSON.stringify(events))),
    };
    const events = JSON.parse(eventsJson) as Row[];
    const pushed = this.callbacks.push
      ? this.callbacks.push(events, clientId, handle)
      : handle.acknowledge(events).then(() => undefined);
    return this.track(pushed.finally(() => ack.free()));
  }

  pull(_channel: number, checkpointsJson: string, sink: never) {
    this.callbacks.pull?.(JSON.parse(checkpointsJson), sink);
    return Promise.resolve({ close() {} });
  }

  resolve(remoteJson: string, localJson: string | undefined): Promise<string> {
    return this.track(
      (async () => {
        const decision = await this.callbacks.resolve!(
          JSON.parse(remoteJson),
          localJson === undefined ? undefined : JSON.parse(localJson),
        );
        return JSON.stringify(decision);
      })(),
    );
  }

  syncError(error: Error): void {
    this.errors.push(error.message);
    this.callbacks.syncError?.(error);
  }

  syncSuccess(): void {}

  pushRejected(eventJson: string, error: Error): void {
    this.callbacks.pushRejected?.(JSON.parse(eventJson), error);
  }

  outboxChanged(): void {}

  pullState(): void {}

  remoteCommitted(_eventsJson?: string): void {}

  canCommit(): boolean {
    return this.canCommitNow;
  }
}

/** Append outbox events (JSON) through `sql`, binding the statements the store plans. */
export async function appendEvents(
  store: Store,
  sql: { query(sql: string, paramsJson: string): Promise<string> },
  eventsJson: string,
): Promise<void> {
  type Stored = {
    id: string;
    type: string;
    collection: string;
    data?: unknown;
    recordId: string;
    createdAt: number;
  };
  const events = JSON.parse(eventsJson) as Stored[];
  const newest = Math.max(...events.map((event) => event.createdAt));
  const plan = JSON.parse(store.appendPlan(events.length, newest)) as [
    string,
    string,
    number,
    number?,
  ][];
  for (const [text, rows, from, to] of plan) {
    const params =
      rows === "prune"
        ? [from]
        : events
            .slice(from, to)
            .flatMap((e) =>
              rows === "events"
                ? [
                    e.id,
                    e.type,
                    e.collection,
                    JSON.stringify(e.data ?? null),
                    e.recordId,
                    e.createdAt,
                  ]
                : [e.id, e.createdAt],
            );
    await sql.query(text, JSON.stringify(params));
  }
}
