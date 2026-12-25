import type {
  ChangeBus,
  ChangeBusEvent,
  ChangeBusEventDataMapFromCollectionConfigMap,
} from "../change-bus";
import type { CollectionConfigMap, CollectionNames } from "../collection";
import { primaryKeyOf } from "../collection/primary-key";
import type { BaseDBAdapter, DBAdapterOperations } from "../db-adapter";
import type { DBExecutor } from "../db-storage";
import { LeaderChangedError } from "../db-storage/errors";
import { json } from "../local-change-store/store";
import { WasmEngine } from "../wasm";
import { PushConflictError } from "./errors";
import type {
  CheckpointSerializer,
  ConflictResolution,
  PullStateEvent,
  PushRejection,
  SyncAdapter,
} from "./types";

export type SyncHandlerDataMap<C extends CollectionConfigMap> =
  ChangeBusEventDataMapFromCollectionConfigMap<C>;

type AnyEvent = ChangeBusEvent<any>;
type Row = Record<string, unknown>;

export interface SyncHandlerConfig<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> {
  collections: C;
  db: DB;
  changeBus: ChangeBus<SyncHandlerDataMap<C>>;
  /** The client-level adapter: it syncs every collection without one of its own. */
  syncAdapter?: SyncAdapter<SyncHandlerDataMap<C>, CollectionNames<C>, TCheckpoint>;
  /** How a collection's checkpoints are stored as strings. */
  checkpointSerializer: (collection: string) => CheckpointSerializer<TCheckpoint>;
  onSyncError?: (error: unknown) => void;
  onSyncSuccess?: () => void;
  /** Decides remote changes to records with pending local writes; without it they stay local. */
  resolveConflict?: ConflictResolution<SyncHandlerDataMap<C>>;
  /** Called with the pulled changes as applied locally (after conflict resolution), e.g. to notify other tabs. */
  onRemoteChangesCommitted?: (changes: ChangeBusEvent<SyncHandlerDataMap<C>>[]) => void;
  /** Fencing check: when it returns false this handler lost leadership and must not write. */
  canCommit?: () => boolean;
  /**
   * Called when an event the provider rejected for good (see `PushRejectedError`) is parked:
   * it stays in the outbox, held with the later events of its record, and is retried. Only
   * `discard` removes it.
   */
  onPushRejected?: (rejection: PushRejection<SyncHandlerDataMap<C>>) => void;
  /** Called after this handler removed events from the outbox, or parked new ones. */
  onOutboxChanged?: () => void;
  /** Progress of a collection's pull (see `CollectionPullState`). */
  onPullState?: (collection: string, event: PullStateEvent) => void;
}

/**
 * The collections a client-level adapter pushes: the ones it lists (every one when it lists
 * none), except those with an adapter of their own, which their own channel pushes.
 */
export function globalSyncCollections(
  collections: CollectionConfigMap<any>,
  syncAdapter: { collections?: readonly PropertyKey[] } | undefined,
): string[] {
  if (!syncAdapter) return [];
  const listed = syncAdapter.collections && new Set(syncAdapter.collections.map(String));
  return collections
    .filter(
      (collection) => !collection.syncAdapter && (!listed || listed.has(String(collection.name))),
    )
    .map(({ name }) => String(name));
}

/** What the core says when `discard` runs in a context that no longer leads. */
const NOT_LEADING = "This context no longer leads the database: the event stays in the outbox.";

/** One server connection of the core: the client-level adapter, or a collection's own. */
interface Channel {
  name: string;
  /** A collection's own adapter, named after it; else the client-level one, `global`. */
  own: boolean;
  collections: string[];
  adapter: SyncAdapter<any, any, any>;
}

/** A pull stream's sink in the core (`Sink` in `crates/ezsync-wasm`). */
interface Sink {
  commit(changesJson: string, checkpointsJson: string, preview: boolean): void;
  error(error: unknown): void;
  caughtUp(collections?: string[]): void;
  previewed(collection: string, hasData: boolean): void;
  count(collection: string, total: number): void;
}

interface Ack {
  acknowledge(eventsJson: string): Promise<void>;
  free(): void;
}

/**
 * Sync on the Rust core (`crates/ezsync-core`'s engine, compiled to WebAssembly): it pushes the
 * outbox, pulls, reconciles conflicts and keeps the `ez_sync_*` tables. This class is its host:
 * it runs the core's SQL and transactions on the DB adapter, and connects it to the sync
 * adapters and the client's callbacks. Only the leader has one.
 */
export class SyncHandler<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> {
  /**
   * Pulled values are kept by record, for at most this many records: values JSON cannot hold
   * (a `Date`, a `bigint`, a Firestore `Timestamp`) cross the core as JSON, and are put back
   * where the core left them unchanged.
   */
  static keptOriginals = 50_000;
  private readonly engine: WasmEngine;
  private readonly channels: Channel[] = [];
  private readonly keys = new Map<string, C[number]>();
  /** Pulled data as the adapter delivered it, by record (see {@link SyncHandler.keptOriginals}). */
  private readonly originals = new Map<string, Row>();
  /** Local rows the core read in the running transaction, by record. */
  private readonly localRows = new Map<string, Row>();
  private readonly unsubscribe: () => void;
  private disposed = false;

  constructor(private readonly config: SyncHandlerConfig<C, DB, TCheckpoint>) {
    for (const collection of config.collections) this.keys.set(String(collection.name), collection);
    if (config.syncAdapter) {
      this.channels.push({
        name: "global",
        own: false,
        collections: globalSyncCollections(config.collections, config.syncAdapter),
        adapter: config.syncAdapter,
      });
    }
    for (const collection of config.collections) {
      if (!collection.syncAdapter) continue;
      const name = String(collection.name);
      this.channels.push({ name, own: true, collections: [name], adapter: collection.syncAdapter });
    }
    this.engine = new WasmEngine(
      this.host(),
      JSON.stringify({
        dialect: config.db.dbStorage.dialect,
        resolver: config.resolveConflict !== undefined,
        keys: config.collections.map((collection) => ({
          collection: String(collection.name),
          primaryKey: collection.primaryField,
        })),
        channels: this.channels.map(({ name, collections, adapter }) => ({
          name,
          collections,
          revisioned: (adapter.revisionedCollections ?? []).map(String),
        })),
      }),
    );
    // A local write is pushed by the channel that syncs its collection, once started.
    this.unsubscribe = config.changeBus.subscribe(
      (events) =>
        this.notifyOutboxChanged(events.map(({ collection }) => collection as CollectionNames<C>)),
      { stream: "local" },
    );
  }

  startCollectionSync<N extends CollectionNames<C>>(collectionName: N): void {
    for (const channel of this.ownChannel(collectionName)) this.engine.start(channel);
  }

  stopCollectionSync<N extends CollectionNames<C>>(collectionName: N): void {
    for (const channel of this.ownChannel(collectionName)) this.engine.stop(channel);
  }

  startAll(): void {
    for (const channel of this.live()) this.engine.start(channel);
  }

  stopAll(): void {
    for (const channel of this.live()) this.engine.stop(channel);
  }

  /** Stop syncing and release the core; a disposed handler does nothing. */
  dispose(): void {
    if (this.disposed) return;
    this.stopAll();
    this.disposed = true;
    this.unsubscribe();
    this.engine.free();
  }

  /** Retry the parked (rejected) events of the started channels now, e.g. after sign-in. */
  retryRejectedPushes(): void {
    if (!this.disposed) this.engine.retryRejected();
  }

  /** Ids of the events parked after a rejection. */
  parkedEventIds(): string[] {
    return this.disposed ? [] : this.engine.parkedIds();
  }

  /**
   * Push outbox events written outside this context, such as by another tab. Only channels
   * that are started push.
   */
  notifyOutboxChanged(collections?: readonly CollectionNames<C>[]): void {
    if (this.disposed) return;
    this.engine.notifyOutboxChanged((collections ?? [...this.keys.keys()]).map(String));
  }

  /** Every channel, or none once disposed. */
  private live(): number[] {
    return this.disposed ? [] : [...this.channels.keys()];
  }

  /** The channel of a collection's own adapter, if it has one. */
  private ownChannel(collectionName: PropertyKey): number[] {
    return this.live().filter((channel) => {
      const { name, own } = this.channels[channel]!;
      return own && name === String(collectionName);
    });
  }

  /** A record's identity as one string. */
  private recordOf(collection: string, key: unknown): string {
    return `${collection}\0${json(key)}`;
  }

  /** The key of the record an event changes; a collection the client does not know uses `id`. */
  private keyOf(event: AnyEvent): unknown {
    if (event.type === "delete") return event.id;
    const collection = String(event.collection);
    const config = this.keys.get(collection) ?? { name: collection, primaryField: "id" };
    return primaryKeyOf(config, event.data as Row);
  }

  /**
   * Remember what the adapter delivered, so values JSON cannot hold are put back (see
   * {@link revive}).
   */
  private remember(events: readonly AnyEvent[]): void {
    for (const event of events) {
      if (!hasRow(event)) continue;
      const record = this.recordOf(String(event.collection), this.keyOf(event));
      this.originals.delete(record);
      this.originals.set(record, event.data as Row);
      if (this.originals.size > SyncHandler.keptOriginals) {
        this.originals.delete(this.originals.keys().next().value!);
      }
    }
  }

  /**
   * An event the core gave back, with each field it left unchanged as the adapter delivered
   * it, or as the local row held it.
   */
  private revive<E extends AnyEvent>(event: E): E {
    if (!hasRow(event)) return event;
    const record = this.recordOf(String(event.collection), this.keyOf(event));
    const sources = [this.originals.get(record), this.localRows.get(record)];
    return { ...event, data: reviveRow(event.data as Row, sources) };
  }

  /**
   * Write a pulled change: a delete, or an update of the row when it exists, else an insert.
   * One of a collection the client does not have is left out.
   */
  private async applyEvent(operations: DBAdapterOperations<C>, event: AnyEvent): Promise<void> {
    const collection = String(event.collection);
    const config = this.keys.get(collection);
    // A change to a collection this client does not have.
    if (!config) return;
    if (event.type === "delete") {
      await operations.delete(collection as never, event.id as never);
      return;
    }
    const row = event.data as Row;
    const key = primaryKeyOf(config, row);
    if ((await readRow(operations, collection, key)) === undefined) {
      await operations.insert(collection as never, row as never);
    } else {
      await operations.update(collection as never, row as never);
    }
  }

  /** The host object the core runs on (see `crates/ezsync-wasm/src/lib.rs`). */
  private host() {
    const { config } = this;
    const { db } = config;
    const storage = db.dbStorage;
    const parse = (text: string) => JSON.parse(text) as unknown;
    return {
      now: () => Date.now(),
      randomId: () => crypto.randomUUID(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      query: (sql: string, params: string) => runSql(storage, sql, params),
      transaction: (run: (tx: object) => Promise<void>) =>
        db
          .transaction((operations, context) =>
            run({
              query: (sql: string, params: string) => runSql(context.sql, sql, params),
              apply: (event: string) =>
                this.applyEvent(operations, this.revive(parse(event) as AnyEvent)),
              get: async (collection: string, key: string) => {
                const row = await readRow(operations, collection, parse(key));
                if (row === undefined) return undefined;
                this.localRows.set(this.recordOf(collection, parse(key)), row);
                return json(row);
              },
            }),
          )
          .finally(() => this.localRows.clear()),
      push: (channel: number, events: string, clientId: string, ack: Ack) =>
        this.push(this.channels[channel]!.adapter, parse(events) as AnyEvent[], clientId, ack),
      pull: (channel: number, checkpoints: string, sink: Sink) =>
        this.pull(this.channels[channel]!, parse(checkpoints) as Row, sink),
      resolve: async (remote: string, local: string | undefined) => {
        const event = this.revive(parse(remote) as AnyEvent);
        const record = this.recordOf(String(event.collection), this.keyOf(event));
        const row = local === undefined ? undefined : (parse(local) as Row);
        const decision = await config.resolveConflict!({
          remote: event as never,
          local: (row && reviveRow(row, [this.localRows.get(record)])) as never,
        });
        return json(decision);
      },
      // Reports. An observer that throws must not reach the core, which cannot unwind.
      syncError: (error: unknown) => observe(() => config.onSyncError?.(error)),
      syncSuccess: () => observe(() => config.onSyncSuccess?.()),
      pushRejected: (event: string, error: unknown) =>
        observe(() => config.onPushRejected?.(this.rejection(parse(event) as AnyEvent, error))),
      outboxChanged: () => observe(() => config.onOutboxChanged?.()),
      pullState: (collection: string, event: string) =>
        observe(() => config.onPullState?.(collection, parse(event) as PullStateEvent)),
      remoteCommitted: (events: string) =>
        observe(() => {
          const applied = (parse(events) as AnyEvent[]).map((event) => this.revive(event));
          for (const event of applied) {
            this.originals.delete(this.recordOf(String(event.collection), this.keyOf(event)));
          }
          config.changeBus.publishRemoteBatch(applied);
          config.onRemoteChangesCommitted?.(applied);
        }),
      canCommit: () => !this.disposed && (config.canCommit?.() ?? true),
    };
  }

  private rejection(event: AnyEvent, error: unknown): PushRejection<SyncHandlerDataMap<C>> {
    const eventId = event.eventId!;
    return {
      event: event as never,
      error,
      discard: async () => {
        if (this.disposed) throw new LeaderChangedError(NOT_LEADING);
        try {
          await this.engine.discard(eventId);
        } catch (error) {
          throw (error as Error).message === NOT_LEADING
            ? new LeaderChangedError(NOT_LEADING)
            : error;
        }
      },
    };
  }

  /**
   * One adapter push. Resolves only once every acknowledgement started during it has
   * finished, awaited by the adapter or not, so the core reads the outbox after them; a failed
   * one rejects. A conflict goes back to the core as the server's events.
   */
  private async push(
    adapter: SyncAdapter<any, any, any>,
    events: AnyEvent[],
    clientId: string,
    ack: Ack,
  ): Promise<string | undefined> {
    const acknowledgements: Promise<unknown>[] = [];
    let pushError: { error: unknown } | undefined;
    try {
      await adapter.push({
        events,
        clientId,
        commitChanges: ({ events: accepted }) => {
          const acknowledgement = ack.acknowledge(json(accepted));
          // Observed below, even when the adapter neither awaits it nor finishes pushing.
          acknowledgement.catch(() => undefined);
          acknowledgements.push(acknowledgement);
          return acknowledgement;
        },
      });
    } catch (error) {
      pushError = { error };
    }
    const results = await Promise.allSettled(acknowledgements);
    ack.free();
    if (pushError?.error instanceof PushConflictError) {
      this.remember(pushError.error.events);
      return json({ conflict: pushError.error.events });
    }
    if (pushError) throw pushError.error;
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return undefined;
  }

  /**
   * Open a channel's pull stream, delivering into the core's `sink`. A collection's own adapter
   * is given no checkpoint map before its first checkpoint; the client-level one an empty map.
   */
  private async pull(
    { adapter, own }: Channel,
    stored: Row,
    sink: Sink,
  ): Promise<{ close(): void }> {
    const { checkpointSerializer } = this.config;
    const entries = Object.entries(stored);
    const checkpoint =
      own && entries.length === 0
        ? undefined
        : Object.fromEntries(
            entries.map(([collection, value]) => [
              collection,
              checkpointSerializer(collection).deserialize(value as string),
            ]),
          );
    const cleanup = await adapter.pull({
      checkpoint,
      commitChanges: ({ changes, checkpoint: next, preview }) => {
        this.remember(changes);
        const serialized = Object.fromEntries(
          Object.entries(next)
            .filter(([, value]) => value !== undefined)
            .map(([collection, value]) => [
              collection,
              checkpointSerializer(collection).serialize(value as TCheckpoint),
            ]),
        );
        sink.commit(json(changes), JSON.stringify(serialized), preview === true);
      },
      onError: (error) => sink.error(error),
      onCaughtUp: (collections) => sink.caughtUp(collections?.map(String)),
      onPreviewed: ({ collection, hasData }) => sink.previewed(String(collection), hasData),
      onCount: ({ collection, total }) => sink.count(String(collection), total),
    });
    return { close: () => cleanup?.() };
  }
}

/** Whether an event carries a row (a create or an update with object data). */
function hasRow(event: AnyEvent): event is Extract<AnyEvent, { data: unknown }> {
  return event.type !== "delete" && typeof event.data === "object" && event.data !== null;
}

/** Run an observer; what it throws is dropped. */
function observe(report: () => void): void {
  try {
    report();
  } catch {
    // An observer cannot fail sync.
  }
}

/** Rows of `sql`, as arrays of cells, in JSON. */
async function runSql(executor: DBExecutor, sql: string, params: string): Promise<string> {
  const { rows } = await executor.exec({
    sql,
    params: JSON.parse(params) as unknown[],
    method: "all",
    rowMode: "array",
  });
  return json(rows);
}

/** A row's fields, each as one of `sources` holds it when it has the same JSON. */
function reviveRow(row: Row, sources: (Row | undefined)[]): Row {
  const revived: Row = {};
  for (const [field, value] of Object.entries(row)) {
    const original = sources.find(
      (source) => source !== undefined && field in source && json(source[field]) === json(value),
    );
    revived[field] = original ? original[field] : value;
  }
  return revived;
}

async function readRow(
  operations: DBAdapterOperations<any>,
  collection: string,
  key: unknown,
): Promise<Row | undefined> {
  const row = operations.getOptional
    ? await operations.getOptional(collection as never, key as never)
    : await operations.get(collection as never, key as never);
  return row as Row | undefined;
}
