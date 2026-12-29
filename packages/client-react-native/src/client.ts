import { AppState } from "react-native";
import { answerWith, connect, type EngineRequest, request } from "./bridge.ts";
import { CollectionClient } from "./collection.ts";
import type {
  Ask,
  Call,
  EngineEvent,
  LocalWrite,
  NativeChange,
  NativePullState,
} from "./messages.ts";
import { runTransaction } from "./database.ts";
import { describeServers, runPull, runPush } from "./servers.ts";
import { keepSame, LiveStore, Store } from "./store.ts";
import type {
  Conflict,
  DatabaseAdapter,
  DurableObject,
  PullState,
  RowKey,
  SyncAdapter,
  SyncClientConfig,
  SyncCollection,
  SyncEvent,
} from "./types.ts";

/** Collects the writes of `SyncClient.write`. */
export interface Writes {
  /** Insert a new row. */
  insert<Row extends object>(collection: SyncCollection<Row>, row: Row): void;
  /** Change some fields of a row, or all. `fields` needs the key's fields too. */
  update<Row extends object>(collection: SyncCollection<Row>, fields: Partial<Row>): void;
  /** Delete the row with this key. */
  delete<Row extends object>(collection: SyncCollection<Row>, key: RowKey<Row>): void;
}

/** A query, and the collections that it reads. */
export interface LiveQuery<Result> {
  /** Run it again after a change to one of these. Default: to any collection. */
  collections?: readonly SyncCollection<any>[];
  /** Reads what the app needs, with `client.query` or with the app's own library. */
  query: (client: SyncClient) => Result | PromiseLike<Result>;
}

/** The clients that have a database open, to close one that Fast Refresh opens again. */
const openFiles = new Map<string | DatabaseAdapter, SyncClient>();

/**
 * A database of synced collections. Writes are saved on the device right away and sent to the
 * server when it can be reached, also after the app was closed in between.
 *
 * Create one client per database file and keep it as long as the app runs.
 */
export class SyncClient {
  /** Resolves once the database is open, and rejects if it cannot be. Calls wait for it. */
  readonly ready: Promise<void>;
  /** For hooks: how many writes wait, kept up to date while something watches it. */
  readonly pendingStore: LiveStore<number>;
  private readonly name: string;
  private readonly disconnect: () => void;
  private readonly listeners = new Set<(event: SyncEvent) => void>();
  private readonly collections: Map<string, CollectionClient<any>>;
  /** The live queries that something watches, with the names of their collections. */
  private readonly liveQueries = new Map<LiveStore<any>, readonly string[] | undefined>();
  /** Calls wait for another client to close the file first. */
  private readonly opening: Promise<unknown> | undefined;
  private closing: Promise<void> | undefined;

  constructor(private readonly config: SyncClientConfig) {
    const names = config.collections.map(({ name }) => name);
    const servers = describeServers(config.servers ?? [], names);
    const call = (method: Call) => this.call(method);
    this.pendingStore = new LiveStore(
      () => this.pendingWrites(),
      (_, next) => next,
    );
    this.collections = new Map(
      config.collections.map((collection) => [
        collection.name,
        new CollectionClient(collection, call, new Store(toPullState())),
      ]),
    );
    const { name, disconnect } = connect({
      onEvent: (event) => this.onEvent(event),
      onAsk: (ask, asked) => this.onAsk(ask, asked),
    });
    this.name = name;
    this.disconnect = disconnect;
    this.opening = this.claimFile();
    this.ready = this.open(servers);
    // An app that does not look at `ready` hears about it from its first call.
    this.ready.catch(() => undefined);
  }

  /** The rows of one of the client's collections. */
  collection<Row extends object>(collection: SyncCollection<Row>): CollectionClient<Row> {
    const found = this.collections.get(collection.name);
    if (!found) {
      throw new Error(`ez_sync: "${collection.name}" is not a collection of this client`);
    }
    return found as CollectionClient<Row>;
  }

  /**
   * Save several writes at once: all of them, or none if one fails.
   *
   * ```ts
   * await client.write((writes) => {
   *   writes.insert(lists, list);
   *   writes.delete(todos, "todo-1");
   * });
   * ```
   */
  async write(collect: (writes: Writes) => void): Promise<void> {
    const writes: LocalWrite[] = [];
    collect({
      insert: ({ name }, row) => writes.push({ type: "insert", collection: name, row }),
      update: ({ name }, row) => writes.push({ type: "update", collection: name, row }),
      delete: ({ name }, key) => writes.push({ type: "delete", collection: name, key }),
    });
    await this.call({ method: "write", writes });
  }

  /**
   * Run a `SELECT` on the tables of the collections. Arguments are strings, numbers, booleans or
   * `null`, for the `?` in the SQL. It cannot write: use `collection` or `write` for that.
   *
   * ```ts
   * const open = await client.query<Todo>("SELECT * FROM todos WHERE done = ?", [false]);
   * ```
   *
   * With a `DatabaseAdapter`, read the database with its own library instead.
   */
  async query<Row extends object>(sql: string, args: readonly unknown[] = []): Promise<Row[]> {
    return (await this.call({ method: "query", sql, arguments: args })) as Row[];
  }

  /** `query` for query builders: each row has its values in the order of the columns. */
  async queryRows(sql: string, args: readonly unknown[] = []): Promise<unknown[][]> {
    return (await this.call({ method: "queryRows", sql, arguments: args })) as unknown[][];
  }

  /**
   * Calls `onData` with the result of `query` now, and again after each change to one of the
   * `collections`, from this app or from the server. A result equal to the one before is left
   * out. Returns a function that stops it.
   *
   * ```ts
   * const stop = client.liveQuery({
   *   collections: [todos],
   *   query: () => client.query<Todo>("SELECT * FROM todos WHERE NOT done ORDER BY title"),
   *   onData: (open) => show(open),
   * });
   * ```
   */
  liveQuery<Result>({
    onData,
    onError,
    ...query
  }: LiveQuery<Result> & {
    onData: (data: Result) => void;
    onError?: (error: Error) => void;
  }): () => void {
    return this.liveStoreOf(query).observeData(onData, onError);
  }

  /** For hooks: the result of a query, kept up to date while something watches it. */
  liveStoreOf<Result>({ collections, query }: LiveQuery<Result>): LiveStore<Result> {
    const names = collections?.map(({ name }) => name);
    for (const collection of collections ?? []) this.collection(collection);
    const live: LiveStore<Result> = new LiveStore(
      async () => query(this),
      keepSame,
      (isWatched) => {
        if (isWatched) this.liveQueries.set(live, names);
        else this.liveQueries.delete(live);
      },
    );
    return live;
  }

  /** Start syncing, or go on after `pause`. */
  start(): void {
    this.tell({ method: "start" });
  }

  /** Stop syncing. The app can still read and write; the writes are sent after the next `start`. */
  pause(): void {
    this.tell({ method: "pause" });
  }

  /**
   * Sync while the app is on screen, and pause while it is in the background. Use it instead of
   * `start` and `pause`. Returns a function that stops it.
   */
  syncWhileVisible(): () => void {
    let isSyncing = false;
    const follow = (state: string | null | undefined) => {
      // iOS is "inactive" for a moment, such as under the control center: go on.
      const isVisible = state === "background" ? false : state === "active" || isSyncing;
      if (isVisible === isSyncing) return;
      isSyncing = isVisible;
      if (isVisible) this.start();
      else this.pause();
    };
    const subscription = AppState.addEventListener("change", follow);
    follow(AppState.currentState);
    return () => {
      subscription.remove();
      follow("background");
    };
  }

  /** Try to send waiting writes now, such as when the network is back. */
  pushNow(): void {
    this.tell({ method: "pushNow" });
  }

  /** Calls `listener` with what the client does and sees. Returns a function that stops it. */
  subscribe(listener: (event: SyncEvent) => void): () => void {
    const entry = (event: SyncEvent) => listener(event);
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  }

  /** How many writes the server has not taken yet, also those it refused. */
  async pendingWrites(): Promise<number> {
    return (await this.call({ method: "pendingCount" })) as number;
  }

  /** Calls `onCount` with how many writes wait, now and after each change. */
  observePendingWrites(
    onCount: (count: number) => void,
    onError?: (error: Error) => void,
  ): () => void {
    return this.pendingStore.observeData(onCount, onError);
  }

  /** The ids of the writes the server refused since the client was opened. */
  async rejectedWrites(): Promise<string[]> {
    return (await this.call({ method: "rejectedIds" })) as string[];
  }

  /** Send the refused writes again now, such as after the user signed in. */
  retryRejected(): void {
    this.tell({ method: "retryRejected" });
  }

  /** Drop a refused write, so that it is not sent again. The local row keeps its value. */
  async discard(writeId: string): Promise<void> {
    await this.call({ method: "discard", writeId });
  }

  /** Stop syncing and close the database. The client cannot be used after this. */
  close(): Promise<void> {
    this.closing ??= this.call({ method: "close" }).then(() => {
      this.disconnect();
      const { database } = this.config;
      if (database && openFiles.get(database) === this) openFiles.delete(database);
    });
    return this.closing;
  }

  /**
   * In development, Fast Refresh runs the app's files again, and the client that the last run
   * made still has the file open.
   */
  private claimFile(): Promise<unknown> | undefined {
    const { database } = this.config;
    if (!__DEV__ || !database) return undefined;
    const previous = openFiles.get(database);
    openFiles.set(database, this);
    if (!previous) return undefined;
    const name = typeof database === "string" ? `"${database}"` : "the app's database";
    console.warn(
      `ez_sync: ${name} was opened again, so the client that had it open was closed. ` +
        "Fast Refresh does this. If you did not change a file, create the client only once.",
    );
    return previous.close();
  }

  private async open(servers: ReturnType<typeof describeServers>): Promise<void> {
    const { database, collections, migrations = [], resolveConflict } = this.config;
    if (this.opening) await this.opening;
    const states = await request({
      type: "open",
      client: this.name,
      database: typeof database === "string" ? database : null,
      appDatabase: typeof database === "object" && database !== null,
      migrations,
      collections: collections.map(({ name, key, table }) => ({ name, key, table })),
      servers,
      resolves: resolveConflict !== undefined,
    });
    for (const [name, state] of Object.entries(states as Record<string, NativePullState>)) {
      this.onPullState(name, state);
    }
  }

  private async call(call: Call): Promise<unknown> {
    if (this.opening) await this.opening;
    return request({ type: "call", client: this.name, call });
  }

  /** A call without a result. It only fails when the client is not open, as `ready` tells. */
  private tell(call: Call): void {
    this.call(call).catch(() => undefined);
  }

  private onPullState(collection: string, state: NativePullState): void {
    this.collections.get(collection)!.pullStore.set(toPullState(state));
  }

  private onEvent(event: EngineEvent): void {
    switch (event.type) {
      case "pullProgress":
        this.onPullState(event.collection, event.state);
        return;
      case "missed":
        for (const collection of this.collections.values()) collection.changed();
        this.refreshQueries();
        void this.pendingStore.refresh();
        return;
      case "outboxChanged":
        void this.pendingStore.refresh();
        return;
      case "localChanges":
      case "remoteChanges":
        for (const [name, collection] of this.collections) {
          const changes = event.changes.filter((change) => change.collection === name);
          if (changes.length === 0) continue;
          collection.changed(new Set(changes.map(({ recordId }) => recordId)));
        }
        this.refreshQueries(new Set(event.changes.map(({ collection }) => collection)));
    }
    if (event.type === "localChanges" || event.type === "writeRejected") {
      void this.pendingStore.refresh();
    }
    for (const listener of this.listeners) listener(event);
  }

  /** Run the live queries again that read these collections, or all of them. */
  private refreshQueries(changed?: ReadonlySet<string>): void {
    for (const [live, names] of this.liveQueries) {
      if (!changed || !names || names.some((name) => changed.has(name))) void live.refresh();
    }
  }

  private onAsk(ask: Ask, asked: EngineRequest): void {
    const { servers, resolveConflict } = this.config;
    switch (ask.kind) {
      case "token":
        void answerWith(asked, () => (servers![ask.server] as DurableObject).token());
        break;
      case "resolve":
        void answerWith(asked, () => resolveConflict!(this.toConflict(ask.remote, ask.local)));
        break;
      case "pull":
        void runPull(servers![ask.server] as SyncAdapter, ask, asked);
        break;
      case "push":
        void runPush(servers![ask.server] as SyncAdapter, ask, asked);
        break;
      case "transaction":
        void runTransaction(this.config.database as DatabaseAdapter, asked);
    }
  }

  private toConflict(
    { type, collection, data, recordId }: NativeChange,
    local: Record<string, unknown> | null,
  ): Conflict {
    if (type !== "delete") return { remote: { type, collection, data }, local: local ?? undefined };
    const { key } = this.config.collections.find(({ name }) => name === collection)!;
    const id =
      key.length === 1
        ? // The text of a number's key looks like a number: the row knows which it is.
          (local?.[key[0]!] ?? recordId)
        : Object.fromEntries(
            (JSON.parse(recordId) as unknown[]).map((value, i) => [key[i]!, value]),
          );
    return { remote: { type, collection, id }, local: local ?? undefined };
  }
}

/** Open a client. It does not sync until `start` or `syncWhileVisible`. */
export function createSyncClient(config: SyncClientConfig): SyncClient {
  return new SyncClient(config);
}

function toPullState(state?: NativePullState): PullState {
  return {
    available: state?.available ?? false,
    hasRemoteData: state?.hasRemoteData ?? undefined,
    caughtUp: state?.caughtUp ?? false,
    progress: { pulled: state?.pulled ?? 0, total: state?.total ?? undefined },
    lastPulledAt: state?.lastPulledAt ?? undefined,
  };
}
