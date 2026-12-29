import type { Call } from "./messages.ts";
import { isSame, LiveStore, type Store } from "./store.ts";
import type { CollectionTable, PullState, RowKey, SyncCollection } from "./types.ts";

type CallEngine = (call: Call) => Promise<unknown>;

export interface SyncCollectionOptions<Row extends object> {
  /** The field of the primary key, or several for a composite key. Default: `id`. */
  key?: (keyof Row & string) | readonly [keyof Row & string, ...(keyof Row & string)[]];
  /**
   * The table to keep the rows in, to query them with SQL. Create it with `migrations`. Without
   * one, rows are kept as JSON, which needs no table.
   */
  table?: string | CollectionTable;
}

/**
 * Describe a synced collection: the type of its rows, and its name on the server.
 *
 * ```ts
 * const todos = syncCollection<Todo>("todos", { table: "todos" });
 * const members = syncCollection<Member>("members", { key: ["groupId", "userId"] });
 * ```
 */
export function syncCollection<Row extends object>(
  name: string,
  { key, table }: SyncCollectionOptions<Row> = {},
): SyncCollection<Row> {
  return {
    name,
    key: typeof key === "object" ? key : [key ?? "id"],
    table: typeof table === "string" ? { name: table } : table,
  };
}

/** The key as the engine names records in changes. */
export function recordIdOf(collection: SyncCollection<any>, key: unknown): string {
  if (typeof key !== "object" || key === null) return String(key);
  return JSON.stringify(collection.key.map((field) => (key as Record<string, unknown>)[field]));
}

function keepRows<Row extends object>(
  collection: SyncCollection<Row>,
  previous: Row[],
  next: Row[],
): Row[] {
  const known = new Map(
    previous.map((row) => [recordIdOf(collection, keyOf(collection, row)), row]),
  );
  const kept = next.map((row) => {
    const old = known.get(recordIdOf(collection, keyOf(collection, row)));
    return old && isSame(old, row) ? old : row;
  });
  const isUnchanged =
    kept.length === previous.length && kept.every((row, i) => row === previous[i]);
  return isUnchanged ? previous : kept;
}

/** A row's key: the value of its field, or an object of a composite key's fields. */
function keyOf<Row extends object>(collection: SyncCollection<Row>, row: Row): unknown {
  const values = row as Record<string, unknown>;
  const [first, ...more] = collection.key as [string, ...string[]];
  return more.length === 0 ? values[first] : row;
}

/** Reads and writes one collection of a client. */
export class CollectionClient<Row extends object> {
  /** For hooks: the rows, kept up to date while something watches them. */
  readonly liveRows: LiveStore<Row[]>;
  private readonly liveRow = new Map<string, LiveStore<Row | undefined>>();

  constructor(
    private readonly collection: SyncCollection<Row>,
    private readonly call: CallEngine,
    /** For hooks: how far the collection's download is. */
    readonly pullStore: Store<PullState>,
  ) {
    this.liveRows = new LiveStore(
      () => this.all(),
      (previous, next) => keepRows(collection, previous, next),
    );
  }

  /** Insert a new row. */
  async insert(row: Row): Promise<void> {
    await this.write({ type: "insert", collection: this.collection.name, row });
  }

  /** Change some fields of a row, or all. `fields` needs the key's fields too. */
  async update(fields: Partial<Row>): Promise<void> {
    await this.write({ type: "update", collection: this.collection.name, row: fields });
  }

  /** Delete the row with this key, or do nothing if there is none. */
  async delete(key: RowKey<Row>): Promise<void> {
    await this.write({ type: "delete", collection: this.collection.name, key });
  }

  /** The row with this key. */
  async get(key: RowKey<Row>): Promise<Row | undefined> {
    const row = await this.call({ method: "get", collection: this.collection.name, key });
    return (row as Row | null) ?? undefined;
  }

  /** Every row, in the order of their keys as text. */
  async all(): Promise<Row[]> {
    return (await this.call({ method: "all", collection: this.collection.name })) as Row[];
  }

  /**
   * Calls `onRows` with every row now, and again after each change, from this app or from the
   * server. A row that did not change stays the same object. Returns a function that stops it.
   */
  observe(onRows: (rows: Row[]) => void, onError?: (error: Error) => void): () => void {
    return this.liveRows.observeData(onRows, onError);
  }

  /** The same for one row; `undefined` while there is none. */
  observeRow(
    key: RowKey<Row>,
    onRow: (row: Row | undefined) => void,
    onError?: (error: Error) => void,
  ): () => void {
    return this.liveRowOf(key).observeData(onRow, onError);
  }

  /** How far the collection's download is. */
  get pullState(): PullState {
    return this.pullStore.get();
  }

  /** Calls `listener` with the pull state now, and after each change. */
  observePullState(listener: (state: PullState) => void): () => void {
    return this.pullStore.observe(listener);
  }

  /** For hooks: one row, kept up to date while something watches it. */
  liveRowOf(key: RowKey<Row>): LiveStore<Row | undefined> {
    const id = recordIdOf(this.collection, key);
    const known = this.liveRow.get(id);
    if (known) return known;
    const live: LiveStore<Row | undefined> = new LiveStore(
      () => this.get(key),
      (previous, next) => (isSame(previous, next) ? previous : next),
      (isWatched) => {
        if (isWatched) this.liveRow.set(id, live);
        else this.liveRow.delete(id);
      },
    );
    this.liveRow.set(id, live);
    return live;
  }

  /** Read what is watched again: these records changed, or any did. */
  changed(recordIds?: ReadonlySet<string>): void {
    void this.liveRows.refresh();
    for (const [id, live] of this.liveRow) {
      if (!recordIds || recordIds.has(id)) void live.refresh();
    }
  }

  private async write(write: (Call & { method: "write" })["writes"][number]): Promise<void> {
    await this.call({ method: "write", writes: [write] });
  }
}
