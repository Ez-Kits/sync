/**
 * A synced collection and the type of its rows. Make one with `syncCollection`.
 */
export interface SyncCollection<Row extends object> {
  /** Its name, as the server knows it. */
  readonly name: string;
  /** The fields of the primary key: one, or several for a composite key. */
  readonly key: readonly string[];
  /** The table that holds its rows, to query them. */
  readonly table?: CollectionTable;
  /** Only for TypeScript: the type of the rows. */
  readonly row?: Row;
}

/** A table with a column for each field to keep. */
export interface CollectionTable {
  readonly name: string;
  /** Columns that hold `0` or `1` for a boolean, next to those declared as `BOOLEAN`. */
  readonly booleans?: readonly string[];
  /** Columns that hold a list or an object as JSON text, next to those declared as `JSON`. */
  readonly json?: readonly string[];
}

/** A record's key: its value, or an object with the fields of a composite key. */
export type RowKey<Row extends object> = string | number | Partial<Row>;

/** A change to one record. */
export interface Change {
  type: "create" | "update" | "delete";
  collection: string;
  /** The key as text, or a JSON array of a composite key's values. */
  recordId: string;
  /** The row's fields. Missing for a deleted record. */
  data?: Record<string, unknown>;
}

/** Something the client did or saw. */
export type SyncEvent =
  /** Writes of this app were saved. */
  | { type: "localChanges"; changes: Change[] }
  /** Changes from the server were saved. */
  | { type: "remoteChanges"; changes: Change[] }
  /** The server took writes, or sent changes. */
  | { type: "synced" }
  /** Syncing failed. The client tries again by itself. */
  | { type: "failed"; reason: string }
  /** The server refused a write for good. See `discard` and `retryRejected`. */
  | { type: "writeRejected"; writeId: string; collection: string; reason: string };

/** How far a collection's download is. */
export interface PullState {
  /** There is something to show: the data was downloaded before, or just now. */
  available: boolean;
  /** Whether the server has data for the collection; `undefined` until known. */
  hasRemoteData: boolean | undefined;
  /** The server's current data is here. */
  caughtUp: boolean;
  /** How many changes this download brought, and how many it will, if the server counted them. */
  progress: { pulled: number; total: number | undefined };
  /** When a download last brought something, in milliseconds since 1970. */
  lastPulledAt: number | undefined;
}

/** A change on its way from or to a server, as sync adapters read and write it. */
export type ChangeEvent =
  | {
      type: "create" | "update";
      collection: string;
      data: any;
      /** The write's id, the same each time it is sent. */
      eventId?: string;
      /** The record's revision, on a server that keeps them. */
      rev?: number;
    }
  | { type: "delete"; collection: string; id: any; eventId?: string; rev?: number };

/**
 * A function whose options an adapter may type more narrowly, such as with its own collections:
 * TypeScript only allows it for methods.
 */
type Callback<Options, Result = void> = { call(options: Options): Result }["call"];

/** Where `SyncAdapter.pull` starts, and what it reports. */
export interface PullOptions {
  /** Where the last pull stopped, by collection. One that was never pulled has none. */
  checkpoint?: Record<string, any>;
  /** Save changes, and with them how far the pull came. */
  commitChanges: Callback<{
    changes: ChangeEvent[];
    checkpoint: Record<string, any>;
    /** These are the first rows, to show early. The pull brings them again. */
    preview?: boolean;
  }>;
  /** The connection failed. The client stops this pull and starts another one later. */
  onError?: (error: unknown) => void;
  /** Everything the server has now was delivered, for these collections or for all. */
  onCaughtUp?: (collections?: readonly any[]) => void;
  /** The first rows of a collection were delivered. */
  onPreviewed?: Callback<{ collection: string; hasData: boolean }>;
  /** How many changes this pull of a collection brings. */
  onCount?: Callback<{ collection: string; total: number }>;
}

/** What `SyncAdapter.push` sends. */
export interface PushOptions {
  /** The writes, in the order they were made. */
  events: ChangeEvent[];
  /** The id of this device's database: the same on every push. */
  clientId?: string;
  /** The server saved these. Writes that are not committed are sent again. */
  commitChanges: Callback<{ events: ChangeEvent[] }, Promise<void>>;
}

/**
 * Syncs with a server of your own. It is the `SyncAdapter` of `@ez-kits/sync-client-core`, so one
 * adapter can serve your web app and your React Native app.
 */
export interface SyncAdapter {
  /** The collections it syncs. Without them, every one that no other server lists. */
  readonly collections?: readonly PropertyKey[];
  /** Turns checkpoints into text and back. The default is JSON. */
  readonly checkpointSerializer?: {
    serialize(checkpoint: any): string;
    deserialize(value: string): any;
  };
  /** The collections whose records have a revision that the server keeps and checks. */
  readonly revisionedCollections?: readonly PropertyKey[];
  /** Bring the server's changes. Return a function that stops your listeners. */
  pull(options: PullOptions): void | (() => void) | Promise<void | (() => void)>;
  /** Send writes, and commit those that the server saved. */
  push(options: PushOptions): void | Promise<void>;
}

/** A Durable Object to sync with. Make one with `durableObject`. */
export interface DurableObject {
  readonly kind: "durableObject";
  readonly url: string;
  readonly token: () => string | Promise<string>;
  readonly collections?: readonly string[];
}

/** A server change to a record that has local writes the server has not taken yet. */
export interface Conflict {
  remote:
    | { type: "create" | "update"; collection: string; data: any }
    | { type: "delete"; collection: string; id: any };
  /** The local row; `undefined` if the record was deleted here. */
  local: any;
}

/**
 * What to do about a `Conflict`: keep the local writes and send them, take the server's change
 * and drop them, or save and send `data` instead.
 */
export type Resolution = "local" | "remote" | { data: unknown };

/** A value in SQLite, as a `DatabaseAdapter` binds and returns it. */
export type SqlValue = string | number | null;

/** An open transaction of the app's database. Placeholders in the SQL are `?1`, `?2` and so on. */
export interface DatabaseTransaction {
  /** Run a statement that returns no rows. */
  execute(sql: string, args: SqlValue[]): Promise<void>;
  /** Run a query. Each row has its values in the order of the query's columns. */
  query(sql: string, args: SqlValue[]): Promise<SqlValue[][]>;
}

/**
 * Keeps the client's data in the app's own SQLite database, opened with any library. Synced rows
 * and the client's bookkeeping are written through that library, so its queries see every change.
 * It needs SQLite 3.24 or newer.
 */
export interface DatabaseAdapter {
  /**
   * Run `work` in one transaction that can write. Commit when it resolves, and roll back and throw
   * when it rejects. The client asks for one transaction at a time.
   */
  transaction(work: (transaction: DatabaseTransaction) => Promise<void>): Promise<void>;
}

export interface SyncClientConfig {
  /**
   * The database file's name, such as `app.db`, in the app's private storage. `null` keeps the
   * data in memory. A `DatabaseAdapter` keeps it in a database that the app opened itself.
   */
  database: string | null | DatabaseAdapter;
  /**
   * SQL that creates and changes the tables of the collections. Each one runs once per database,
   * in order. Not with a `DatabaseAdapter`: that database is the app's to migrate.
   */
  migrations?: readonly string[];
  collections: readonly SyncCollection<any>[];
  /** Where to sync. A collection that none of them syncs stays on the device. */
  servers?: readonly (DurableObject | SyncAdapter)[];
  /**
   * Decides conflicts. Without it, local writes win. The database waits for it: decide quickly,
   * and do not use the client in it. If it throws, the server's changes are tried again later.
   */
  resolveConflict?: (conflict: Conflict) => Resolution | Promise<Resolution>;
}
