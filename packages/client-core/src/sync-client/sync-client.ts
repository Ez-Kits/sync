import type {
  ChangeBus,
  ChangeBusEvent,
  ChangeBusEventDataMapFromCollectionConfigMap,
} from "../change-bus";
import {
  createCheckpointStorage,
  jsonCheckpointSerializer,
  type CheckpointStorage,
} from "../checkpoint-storage";
import {
  CollectionRuntime,
  TransactionCollection,
  type CollectionConfigMap,
  type CollectionNames,
  type CollectionRuntimeStorage,
  type TCollectionRuntimeRecord,
} from "../collection";
import {
  executeLocalMutations,
  isLocalMutationCommitted,
  toChangeBusEvent,
  type CommittedLocalMutation,
  type LocalMutationOutcome,
  type LocalMutationWriter,
  type MutationSink,
} from "../collection/local-mutation";
import type { BaseDBAdapter } from "../db-adapter";
import { createLocalChangeStore } from "../local-change-store/store";
import {
  DBStorageDestroyUnsupportedError,
  isRetriableError,
  type DBRole,
  type DBStorage,
} from "../db-storage";
import { SyncHandler, globalSyncCollections } from "../sync-handler/sync-handler";
import type { CheckpointSerializer, SyncStatusEvent } from "../sync-handler";
import { deepEqual } from "./deep-equal";
import {
  PendingWritesError,
  PendingWritesTracker,
  WaitForPushedError,
  type PendingWrites,
  type WaitForPushedOptions,
} from "./pending-writes";
import {
  PullStateTracker,
  WaitForPulledError,
  type PullState,
  type WaitForPulledOptions,
} from "./pull-state";
import { SyncTabChannel } from "./tab-channel";
import type {
  DestroyOptions,
  DisposeOptions,
  LiveQueryFn,
  QueryFn,
  SubscribeFn,
  SyncClient,
  SyncClientConfig,
  SyncClientTransaction,
} from "./types";

type NetworkHost = {
  navigator?: { onLine?: boolean };
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

/** Attempts per local mutation when the leader changes mid-commit. */
const MAX_COMMIT_ATTEMPTS = 3;

function getNetworkHost(): NetworkHost {
  return globalThis as NetworkHost;
}

function isBrowserNetworkAvailable(): boolean {
  const { navigator: networkNavigator } = getNetworkHost();
  if (!networkNavigator) return true;
  return networkNavigator.onLine !== false;
}

function assertDBAdapter(dbAdapter: BaseDBAdapter<any, any, any> | undefined): void {
  if (
    typeof dbAdapter?.commitLocalMutation !== "function" ||
    typeof dbAdapter.dbStorage?.transaction !== "function"
  ) {
    throw new Error("Sync clients require a database adapter with a DB storage.");
  }
}

/** A collection synced by both its own adapter and the client-level one would be pushed twice. */
function assertSingleSyncAdapter(
  collections: CollectionConfigMap<any>,
  syncAdapter: { collections?: readonly PropertyKey[] } | undefined,
): void {
  const listed = new Set((syncAdapter?.collections ?? []).map(String));
  const both = collections.find(
    (collection) => collection.syncAdapter && listed.has(String(collection.name)),
  );
  if (both) {
    throw new Error(
      `Collection "${String(both.name)}" has its own syncAdapter and is also synced by the ` +
        "client-level syncAdapter. Configure it in one place only.",
    );
  }
}

/** Collections no sync adapter handles: their writes never enter the outbox. */
function localOnlyCollections(
  collections: CollectionConfigMap<any>,
  syncAdapter: { collections?: readonly PropertyKey[] } | undefined,
): Set<string> {
  const synced = new Set(globalSyncCollections(collections, syncAdapter));
  return new Set(
    collections
      .filter((collection) => !collection.syncAdapter && !synced.has(String(collection.name)))
      .map((collection) => String(collection.name)),
  );
}

export class SyncClientImpl<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> implements SyncClient<C, DB, TCheckpoint> {
  readonly collections: TCollectionRuntimeRecord<C>;
  private readonly dbAdapter: DB;
  /** The outbox and sync state, in the `ez_sync_*` tables of the adapter's storage. */
  private readonly localChangeStore: ReturnType<typeof createLocalChangeStore>;
  private readonly checkpoints: CheckpointStorage<CollectionNames<C>, TCheckpoint>;
  private readonly serializerFor: (collection: string) => CheckpointSerializer<TCheckpoint>;
  private readonly dbStorage: DBStorage;
  private readonly tabs: SyncTabChannel;
  private readonly localOnly: Set<string>;
  private appliedRole: DBRole | undefined;
  /** Storage ready and local-change store initialized; nothing touches the database before. */
  private readonly initialized: Promise<void>;
  private isInitialized = false;
  /** Why the database is not usable yet; `starting` would hide it and never end. */
  private startupError: unknown;
  private syncHandler: SyncHandler<C, DB, TCheckpoint> | undefined;
  private wantsSync = false;
  private networkCleanup: (() => void) | undefined;
  private status: SyncStatusEvent = { status: "stopped", changedAt: Date.now() };
  private statusListeners = new Set<(event: SyncStatusEvent) => void>();
  private roleListeners = new Set<(role: DBRole) => void>();
  private destroyedListeners = new Set<() => void>();
  /** The local database was deleted, by this or another context. */
  private destroyed = false;
  private liveQueries = new Set<() => void>();
  private readonly pendingWrites: PendingWritesTracker;
  private readonly pullState: PullStateTracker;
  /** Rejects the open `waitForPushed` and `waitForPulled` calls; called by `dispose`. */
  private waiters = new Set<() => void>();
  private cleanups: Array<() => void> = [];

  constructor(
    private config: SyncClientConfig<C, DB, TCheckpoint>,
    private changeBus: ChangeBus<ChangeBusEventDataMapFromCollectionConfigMap<C>>,
  ) {
    assertDBAdapter(config.dbAdapter);
    assertSingleSyncAdapter(config.collections, config.syncAdapter);
    this.localOnly = localOnlyCollections(config.collections, config.syncAdapter);
    this.dbAdapter = config.dbAdapter;
    this.localChangeStore = createLocalChangeStore(config.dbAdapter.dbStorage);
    // In the adapter's own store, so a pulled checkpoint commits in the transaction of its rows.
    // Serialized by the client's `checkpointSerializer`, else by the adapter that syncs the collection.
    const ownAdapters = new Map(
      config.collections.map((collection) => [String(collection.name), collection.syncAdapter]),
    );
    this.serializerFor = (collectionName) =>
      config.checkpointSerializer ??
      (ownAdapters.get(collectionName) ?? config.syncAdapter)?.checkpointSerializer ??
      jsonCheckpointSerializer;
    this.checkpoints = createCheckpointStorage(this.localChangeStore, this.serializerFor);
    this.dbStorage = config.dbAdapter.dbStorage;
    this.tabs = new SyncTabChannel(this.dbStorage.key);
    // The leader's state is the one every context shows.
    this.pullState = new PullStateTracker(
      config.collections
        .map(({ name }) => String(name))
        .filter((name) => !this.localOnly.has(name)),
      (state) => {
        if (this.appliedRole === "leader") this.tabs.broadcastPullState(state);
      },
    );
    this.pendingWrites = new PendingWritesTracker(async () => {
      await this.initialized;
      return this.localChangeStore.getPendingEventKeys();
    });

    const mutations: MutationSink = { commit: (fn) => this.commitMutations(fn) };
    const storage: CollectionRuntimeStorage = {
      resolve: async () => {
        await this.initialized;
        return { dbAdapter: this.dbAdapter, mutations };
      },
    };
    this.collections = Object.fromEntries(
      config.collections.map((col) => [col.name, new CollectionRuntime(col, storage, changeBus)]),
    ) as unknown as TCollectionRuntimeRecord<C>;

    this.cleanups.push(
      // Before initialization, the current role is applied once it completes.
      this.dbStorage.onRoleChange((role) => {
        if (this.isInitialized) this.applyRole(role);
      }),
      this.dbStorage.onInvalidate(() => {
        this.tabs.reset();
        this.rerunLiveQueries();
        this.pendingWrites.refresh();
        if (this.appliedRole === "follower") this.tabs.requestState();
        // A new leader does not know this context wants sync.
        if (this.wantsSync && this.appliedRole === "follower") this.tabs.requestSync();
      }),
      this.dbStorage.onError((error) => this.reportStorageError(error)),
      // Another context deleted the database: this client cannot be used anymore.
      this.dbStorage.onDestroyed?.(() => void this.disposeDestroyed()) ?? (() => undefined),
      this.tabs.subscribe({
        changes: ({ events, source }) => {
          this.changeBus.publishRemoteBatch(events);
          // Another context committed these to the outbox the leader pushes from.
          if (source === "local") {
            this.syncHandler?.notifyOutboxChanged(
              events.map((event) => event.collection as CollectionNames<C>),
            );
          }
        },
        invalidate: () => this.rerunLiveQueries(),
        syncRequest: () => {
          if (this.appliedRole === "leader" && !this.wantsSync) this.startSync();
        },
        outbox: (parked) => {
          if (this.appliedRole !== "leader") this.pendingWrites.setParked(parked);
        },
        pullState: (state) => {
          if (this.appliedRole !== "leader") this.pullState.replace(state);
        },
        stateRequest: () => {
          // Only the leader has a sync handler, and answers.
          if (!this.syncHandler) return;
          this.publishParked(this.syncHandler);
          this.tabs.broadcastPullState(this.pullState.current);
        },
      }),
      // Every committed local write, pull and other context's write can change the outbox.
      this.changeBus.subscribe(() => this.pendingWrites.refresh()),
      this.changeBus.subscribe((events) => this.tabs.broadcastChanges(events, "local"), {
        stream: "local",
      }),
    );
    this.initialized = this.dbStorage.ready
      .then(() => this.localChangeStore.initialize())
      .then(() => this.dbAdapter.initialize?.());
    void this.initialized.then(
      () => {
        this.isInitialized = true;
        this.applyRole(this.dbStorage.role);
        void this.markCheckpointedCollections();
      },
      (error: unknown) => this.reportStorageError(error),
    );
  }

  get role(): DBRole {
    return this.appliedRole ?? "follower";
  }

  subscribe: SubscribeFn<C> = (...args: unknown[]) => {
    type DataMap = ChangeBusEventDataMapFromCollectionConfigMap<C>;
    if (args.length === 1 && typeof args[0] === "function") {
      return this.changeBus.subscribe(
        args[0] as (events: ChangeBusEvent<DataMap, keyof DataMap>[]) => void,
      );
    }
    if (args.length === 2 && typeof args[0] === "function" && typeof args[1] === "object") {
      return this.changeBus.subscribe(
        args[0] as (events: ChangeBusEvent<DataMap, keyof DataMap>[]) => void,
        args[1] as { stream?: "local" | "remote" | "both" },
      );
    }
    if (args.length === 2 || args.length === 3) {
      const [collectionOrCollections, cb] = args as [
        CollectionNames<C> | readonly CollectionNames<C>[],
        (events: ChangeBusEvent<DataMap, keyof DataMap>[]) => void,
      ];
      const options = (args[2] ?? undefined) as
        | { stream?: "local" | "remote" | "both" }
        | undefined;
      if (Array.isArray(collectionOrCollections)) {
        return this.changeBus.subscribe(
          collectionOrCollections as readonly CollectionNames<C>[],
          cb as (events: ChangeBusEvent<DataMap, keyof DataMap>[]) => void,
          options,
        );
      }
      return this.changeBus.subscribe(
        collectionOrCollections as CollectionNames<C>,
        cb as (events: ChangeBusEvent<DataMap, keyof DataMap>[]) => void,
        options,
      );
    }
    throw new TypeError(
      "subscribe: expected (cb[, options]), (collection, cb[, options]), or (collections, cb[, options])",
    );
  };

  liveQuery: LiveQueryFn<C, DB> = (options) => {
    const { collections, query, onData, onError, isEqual = deepEqual } = options;
    type TResult = Parameters<typeof onData>[0];
    // `dispose` ends every live query too: a run that it cuts off must not report a failure.
    const stopped = () => !this.liveQueries.has(rerun);
    let running = false;
    let runAgain = false;
    // Holds no result until there is one to compare with, also after a failed run: the first
    // success after a failure is delivered, which tells the caller it recovered.
    let last: { result: TResult } | undefined;

    // A rejection nobody handles: what a failure without `onError` has always been.
    const report = (error: unknown) => void Promise.reject(error);
    const deliver = (callback: () => void) => {
      try {
        callback();
      } catch (error) {
        report(error);
      }
    };
    const runQuery = async () => {
      let result: TResult;
      let changed: boolean;
      try {
        await this.initialized;
        result = await query(this.dbAdapter.queryBuilder, this.dbAdapter.querySchema);
        changed = !last || !isEqual(last.result, result);
      } catch (error) {
        if (stopped()) return;
        last = undefined;
        if (onError) deliver(() => onError(error));
        else report(error);
        return;
      }
      if (stopped() || !changed) return;
      last = { result };
      deliver(() => onData(result));
    };
    // One run at a time, so results arrive in the order of the reads. Changes during a run are
    // covered by one more run after it, which also spares the reads a burst of writes would cost.
    const rerun = async () => {
      if (running) {
        runAgain = true;
        return;
      }
      running = true;
      do {
        runAgain = false;
        await runQuery();
      } while (runAgain && !stopped());
      running = false;
    };

    this.liveQueries.add(rerun);
    void rerun();

    const unsubscribe = collections
      ? this.changeBus.subscribe(collections, rerun)
      : this.changeBus.subscribe(rerun);
    return () => {
      this.liveQueries.delete(rerun);
      unsubscribe();
    };
  };

  query: QueryFn<DB> = async (query) => {
    await this.initialized;
    return query(this.dbAdapter.queryBuilder, this.dbAdapter.querySchema);
  };

  getCheckpoint = async <N extends CollectionNames<C>>(collection: N) => {
    await this.initialized;
    return this.checkpoints.getCheckpoint(collection);
  };

  saveCheckpoint = async <N extends CollectionNames<C>>(
    collection: N,
    checkpoint: TCheckpoint | undefined,
  ) => {
    await this.initialized;
    if (checkpoint !== undefined) {
      await this.checkpoints.saveCheckpoint(collection, checkpoint);
      return;
    }
    // A full re-pull: with its revisions kept, every pulled record would count as already seen.
    await this.dbAdapter.transaction(async (_tx, { sql }) => {
      await this.checkpoints.saveCheckpoint(collection, undefined, sql);
      await this.localChangeStore.removeRevisions(String(collection), sql);
    });
  };

  startSync = () => {
    this.wantsSync = true;
    this.attachNetworkListeners();
    if (this.appliedRole === "follower") this.tabs.requestSync();
    if (isBrowserNetworkAvailable()) {
      this.start();
    } else {
      this.setStatus("offline");
    }
  };

  stopSync = () => {
    this.wantsSync = false;
    this.detachNetworkListeners();
    this.syncHandler?.stopAll();
    this.setStatus("stopped");
  };

  retryRejectedPushes = () => {
    this.syncHandler?.retryRejectedPushes();
  };

  getPendingWrites = () => this.pendingWrites.read() as Promise<PendingWrites<CollectionNames<C>>>;

  subscribePendingWrites = (listener: (pending: PendingWrites<CollectionNames<C>>) => void) =>
    this.pendingWrites.subscribe(listener as (pending: PendingWrites) => void);

  waitForPushed = ({ timeoutMs }: WaitForPushedOptions = {}) =>
    new Promise<void>((resolve, reject) => {
      let last: PendingWrites | undefined;
      let offline = false;
      const cleanups: Array<() => void> = [];
      const finish = (reason?: WaitForPushedError["reason"]) => {
        for (const cleanup of cleanups) cleanup();
        if (reason) reject(new WaitForPushedError(reason, last));
        else resolve();
      };
      // Parked writes may never be accepted: waiting for them would not end.
      const check = () => {
        if (!last) return;
        if (last.total === last.rejected) finish();
        else if (offline) finish("offline");
      };
      const onDispose = () => finish("disposed");
      this.waiters.add(onDispose);
      cleanups.push(() => this.waiters.delete(onDispose));
      if (timeoutMs !== undefined) {
        const timer = setTimeout(() => finish("timeout"), timeoutMs);
        cleanups.push(() => clearTimeout(timer));
      }
      cleanups.push(
        this.subscribeStatus(({ status }) => {
          offline = status === "offline" || !isBrowserNetworkAvailable();
          check();
        }),
        this.pendingWrites.subscribe((pending) => {
          last = pending;
          check();
        }),
      );
    });

  getPullState = () => this.pullState.current as PullState<CollectionNames<C>>;

  subscribePullState = (listener: (state: PullState<CollectionNames<C>>) => void) =>
    this.pullState.subscribe(listener as (state: PullState) => void);

  waitForPulled = ({
    collections,
    until = "caughtUp",
    timeoutMs,
  }: WaitForPulledOptions<CollectionNames<C>> = {}) =>
    new Promise<void>((resolve, reject) => {
      const names: string[] = collections ? [...collections] : Object.keys(this.pullState.current);
      const missing = names.find((name) => !this.pullState.has(name));
      if (missing !== undefined) {
        reject(new Error(`Collection "${missing}" is not pulled: no sync adapter syncs it.`));
        return;
      }
      let done = false;
      const cleanups: Array<() => void> = [];
      const finish = (reason?: WaitForPulledError["reason"]) => {
        done = true;
        for (const cleanup of cleanups) cleanup();
        if (reason) reject(new WaitForPulledError(reason, this.pullState.current));
        else resolve();
      };
      const onDispose = () => finish("disposed");
      this.waiters.add(onDispose);
      cleanups.push(() => this.waiters.delete(onDispose));
      if (timeoutMs !== undefined) {
        const timer = setTimeout(() => finish("timeout"), timeoutMs);
        cleanups.push(() => clearTimeout(timer));
      }
      // The current status is emitted at once: only a later stop ends the wait.
      let current = true;
      cleanups.push(
        this.subscribeStatus(({ status }) => {
          if (!current && status === "stopped") finish("stopped");
          current = false;
        }),
        this.pullState.subscribe((state) => {
          if (names.every((name) => state[name]![until])) finish();
        }),
      );
      // Finished while subscribing: the subscriptions added after `finish` ran are ended too.
      if (done) for (const cleanup of cleanups) cleanup();
    });

  dispose = async ({ deleteDatabase = false, ifPendingWrites }: DisposeOptions = {}) => {
    if (deleteDatabase) {
      await this.deleteDatabase(ifPendingWrites);
      return;
    }
    this.teardown();
    try {
      await this.dbAdapter.close?.();
    } finally {
      await this.dbStorage.close();
    }
  };

  destroy = (options: DestroyOptions = {}) => this.dispose({ ...options, deleteDatabase: true });

  subscribeDestroyed = (listener: () => void) => {
    if (this.destroyed) {
      this.notifyDestroyed(listener);
      return () => undefined;
    }
    this.destroyedListeners.add(listener);
    return () => this.destroyedListeners.delete(listener);
  };

  private async deleteDatabase(ifPendingWrites: DestroyOptions["ifPendingWrites"]): Promise<void> {
    // Already deleted, here or by another context.
    if (this.destroyed) return;
    const { dbStorage } = this;
    if (!dbStorage.destroy) throw new DBStorageDestroyUnsupportedError();
    if (ifPendingWrites !== "discard") {
      const pending = await this.getPendingWrites();
      if (pending.total > 0) throw new PendingWritesError(pending);
    }
    this.teardown();
    try {
      await this.dbAdapter.close?.();
    } finally {
      await dbStorage.destroy();
    }
    this.markDestroyed();
  }

  /** Another context deleted the database: stop like `dispose`, then tell the app. */
  private async disposeDestroyed(): Promise<void> {
    this.teardown();
    this.markDestroyed();
    try {
      await this.dbAdapter.close?.();
    } catch {
      // The database is gone; there is nothing left to report this to.
    }
  }

  private markDestroyed(): void {
    this.destroyed = true;
    for (const listener of this.destroyedListeners) this.notifyDestroyed(listener);
    this.destroyedListeners.clear();
  }

  private notifyDestroyed(listener: () => void): void {
    try {
      listener();
    } catch {
      // One observer must not block delivery to other observers.
    }
  }

  /** Stop sync and release every listener; the storage is closed by the caller. */
  private teardown(): void {
    for (const reject of this.waiters) reject();
    this.stopSync();
    this.syncHandler?.dispose();
    this.syncHandler = undefined;
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.tabs.close();
    this.liveQueries.clear();
    this.pendingWrites.close();
    this.pullState.close();
    this.statusListeners.clear();
    this.roleListeners.clear();
  }

  subscribeStatus = (listener: (event: SyncStatusEvent) => void) => {
    this.statusListeners.add(listener);
    try {
      listener(this.status);
    } catch {
      // A status observer cannot interrupt client construction or subscription.
    }
    return () => this.statusListeners.delete(listener);
  };

  subscribeRole = (listener: (role: DBRole) => void) => {
    this.roleListeners.add(listener);
    try {
      listener(this.role);
    } catch {
      // A role observer cannot interrupt subscription.
    }
    return () => this.roleListeners.delete(listener);
  };

  transaction = async <T>(fn: (tx: SyncClientTransaction<C>) => Promise<T>): Promise<T> => {
    await this.initialized;
    const { result, applied } = await this.commitMutations((writer) =>
      fn({ collections: this.transactionCollections(writer) }),
    );
    this.changeBus.publishLocalBatch(applied.map(toChangeBusEvent));
    return result;
  };

  private transactionCollections(writer: LocalMutationWriter): TCollectionRuntimeRecord<C> {
    return Object.fromEntries(
      this.config.collections.map((col) => [col.name, new TransactionCollection(col, writer)]),
    ) as unknown as TCollectionRuntimeRecord<C>;
  }

  /**
   * Commit through the adapter. A leader change aborts the transaction; retry it on the
   * next leader unless the previous attempt already reached the database. A transaction
   * commits all its mutations or none, so its first one tells.
   */
  private async commitMutations<T>(
    fn: (writer: LocalMutationWriter) => Promise<T>,
  ): Promise<LocalMutationOutcome<T>> {
    const { localChangeStore } = this;
    let previous: LocalMutationOutcome<T> | undefined;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const first = previous?.applied[0];
        if (first && (await isLocalMutationCommitted(localChangeStore, first))) return previous!;
        const applied: CommittedLocalMutation[] = [];
        const outcome = { applied } as LocalMutationOutcome<T>;
        previous = outcome;
        await executeLocalMutations(
          this.dbAdapter,
          localChangeStore,
          async (writer) => (outcome.result = await fn(writer)),
          { applied, localOnly: (collection) => this.localOnly.has(collection) },
        );
        return outcome;
      } catch (error) {
        if (!isRetriableError(error) || attempt >= MAX_COMMIT_ATTEMPTS) throw error;
      }
    }
  }

  private rerunLiveQueries(): void {
    for (const rerun of this.liveQueries) rerun();
  }

  private setStatus(status: SyncStatusEvent["status"], error?: unknown): void {
    this.status = { status, error, changedAt: Date.now() };
    try {
      this.config.onSyncStatus?.(this.status);
    } catch {
      // Application observers must not interrupt sync lifecycle transitions.
    }
    for (const listener of this.statusListeners) {
      try {
        listener(this.status);
      } catch {
        // One observer must not block delivery to other observers.
      }
    }
  }

  private reportStorageError(error: unknown): void {
    if (!this.appliedRole) this.startupError = error;
    this.setStatus("error", error);
  }

  /** Only the leader gets a sync handler. */
  private applyRole(role: DBRole): void {
    if (this.appliedRole === role) return;
    const previousRole = this.role;
    const hadStartupError = this.startupError !== undefined;
    this.startupError = undefined;
    this.appliedRole = role;
    this.syncHandler?.dispose();
    const handler = role === "leader" ? this.createSyncHandler() : undefined;
    this.syncHandler = handler;
    // A new leader's handler has parked nothing and pulled nothing yet; a follower asks the leader.
    if (handler) {
      this.publishParked(handler);
      for (const name of Object.keys(this.pullState.current)) {
        this.pullState.apply(name, { type: "stopped" });
      }
      this.tabs.broadcastPullState(this.pullState.current);
    } else {
      this.pendingWrites.setParked([]);
      this.tabs.requestState();
    }
    if (previousRole !== role) {
      for (const listener of this.roleListeners) {
        try {
          listener(role);
        } catch {
          // One observer must not block delivery to other observers.
        }
      }
    }
    if (this.wantsSync && role === "follower") this.tabs.requestSync();
    if (this.wantsSync && isBrowserNetworkAvailable()) this.reconcileSync();
    else if (hadStartupError) this.setStatus(this.wantsSync ? "offline" : "stopped");
  }

  private createSyncHandler(): SyncHandler<C, DB, TCheckpoint> {
    const handler: SyncHandler<C, DB, TCheckpoint> = new SyncHandler<C, DB, TCheckpoint>({
      collections: this.config.collections,
      db: this.dbAdapter,
      changeBus: this.changeBus,
      checkpointSerializer: this.serializerFor,
      syncAdapter: this.config.syncAdapter,
      onSyncError: (error) => this.setStatus("error", error),
      onSyncSuccess: () => this.setStatus("syncing"),
      resolveConflict: this.config.resolveConflict,
      onRemoteChangesCommitted: (changes) => this.tabs.broadcastChanges(changes, "pull"),
      onPushRejected: (rejection) => {
        try {
          this.config.onPushRejected?.(rejection);
        } catch {
          // An application observer must not fail the push that reported the rejection.
        }
      },
      onOutboxChanged: () => {
        if (this.syncHandler === handler) this.publishParked(handler);
      },
      onPullState: (collection, event) => {
        if (this.syncHandler === handler) this.pullState.apply(collection, event);
      },
      canCommit: () => this.syncHandler === handler && this.dbStorage.role === "leader",
    });
    return handler;
  }

  /** Collections with a stored checkpoint were pulled before: their local data can be shown. */
  private async markCheckpointedCollections(): Promise<void> {
    const store = this.localChangeStore;
    try {
      const names = Object.keys(this.pullState.current);
      const stored = await Promise.all(names.map((name) => store.getCheckpoint(name)));
      this.pullState.markCheckpointed(names.filter((_, index) => stored[index] !== undefined));
    } catch {
      // Only an earlier `available`; the pull reports it too.
    }
  }

  /** Take the leader's parked event ids, and send them to the other contexts. */
  private publishParked(handler: SyncHandler<C, DB, TCheckpoint>): void {
    const parked = handler.parkedEventIds();
    this.pendingWrites.setParked(parked);
    this.tabs.broadcastOutbox(parked);
  }

  private start(): void {
    if (this.startupError !== undefined) {
      this.setStatus("error", this.startupError);
      return;
    }
    this.setStatus("starting");
    this.reconcileSync();
  }

  private reconcileSync(): void {
    if (!this.appliedRole) return;
    if (!this.syncHandler) {
      this.setStatus("idle");
      return;
    }
    this.syncHandler.startAll();
    this.setStatus("syncing");
  }

  private attachNetworkListeners(): void {
    const host = getNetworkHost();
    if (this.networkCleanup || !host.addEventListener || !host.removeEventListener) {
      return;
    }

    // Listeners exist only while sync is wanted (attached in startSync, removed in stopSync).
    const onOnline = () => this.start();
    // Going offline pauses sync but keeps leadership.
    const onOffline = () => {
      this.syncHandler?.stopAll();
      this.setStatus("offline");
    };

    host.addEventListener("online", onOnline);
    host.addEventListener("offline", onOffline);
    this.networkCleanup = () => {
      host.removeEventListener?.("online", onOnline);
      host.removeEventListener?.("offline", onOffline);
    };
  }

  private detachNetworkListeners(): void {
    this.networkCleanup?.();
    this.networkCleanup = undefined;
  }
}
