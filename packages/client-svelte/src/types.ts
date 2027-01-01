import type {
  BaseDBAdapter,
  CollectionConfigMap,
  CollectionNames,
  InferCheckpointMap,
  PendingWrites,
  SyncClient,
  SyncClientConfig,
} from "@ez-kits/sync-client-core";
import type {
  LiveQueryState,
  PullStateSummary,
  ScopedClientsOptions,
} from "@ez-kits/sync-client-core/bindings";
import type { Component, Snippet } from "svelte";

export interface CreateSyncClientSvelteOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> extends SyncClientConfig<C, DB, TCheckpoint> {}

export interface SyncClientSvelteFunctions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> {
  useSyncClient: () => SyncClient<C, DB, TCheckpoint>;
  useLiveQuery: UseLiveQuery<C, DB>;
  /** The client's pending (unpushed) writes, kept current; see `subscribePendingWrites`. */
  usePendingWrites: () => UsePendingWritesResult<CollectionNames<C>>;
  /**
   * The pull state of `collections` (default: every pulled one) combined, kept current; see
   * `subscribePullState`. A function follows names that change.
   */
  usePullState: <N extends CollectionNames<C>>(
    collections?: readonly N[] | (() => readonly N[] | undefined),
  ) => UsePullStateResult<N>;
}

export interface CreateSyncClientSvelteResult<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
> extends SyncClientSvelteFunctions<C, DB, TCheckpoint> {
  /** The client itself. Use it anywhere, also outside components. */
  syncClient: SyncClient<C, DB, TCheckpoint>;
}

/**
 * Options of the scoped form: one client per scope (e.g. per signed-in user), built when
 * `SyncClientProvider` first renders that scope.
 */
export interface CreateScopedSyncClientSvelteOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> extends ScopedClientsOptions<C, DB, TCheckpoint> {}

export interface CreateScopedSyncClientSvelteResult<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
> extends SyncClientSvelteFunctions<C, DB, TCheckpoint> {
  SyncClientProvider: Component<ScopedSyncClientProviderProps>;
}

export interface ScopedSyncClientProviderProps {
  /**
   * Which client to provide, e.g. the signed-in user's id. Changing it disposes the previous
   * scope's client and remounts `children`, so no component state crosses scopes.
   */
  scope: string;
  /** Rendered while the scope's database opens. Default: nothing. */
  fallback?: Snippet;
  children: Snippet;
}

export type UseLiveQuery<C extends CollectionConfigMap, DB extends BaseDBAdapter<C, any, any>> = <
  TResult,
>(
  options: UseLiveQueryOptions<CollectionNames<C>, DB, TResult>,
) => UseLiveQueryResult<TResult>;

export interface UseLiveQueryOptions<
  TCollectionName,
  DB extends BaseDBAdapter<any, any, any>,
  TResult,
> {
  /**
   * Rerun when these change. Default: on any change. A function follows names that
   * change.
   */
  collections?: TCollectionName[] | (() => TCollectionName[] | undefined);
  /**
   * Reruns whenever the watched collections change. `$state`, a prop or other reactive state
   * that it reads before its first `await` is tracked: when it changes, the query reruns at once.
   */
  query: (db: DB["queryBuilder"], schema: DB["querySchema"]) => TResult | PromiseLike<TResult>;
  /** Whether two results are the same, so the later one updates nothing. Default: `deepEqual`. */
  isEqual?: (previous: TResult, next: TResult) => boolean;
}

/** Reactive when read as properties, so do not destructure it. */
export type UseLiveQueryResult<TResult> = Readonly<LiveQueryState<TResult>>;

/** Reactive when read as properties, so do not destructure it. */
export interface UsePendingWritesResult<TCollectionName extends string = string> extends Readonly<
  PendingWrites<TCollectionName>
> {
  /** `true` until the outbox was first read; the counts are 0 until then. */
  readonly isPending: boolean;
}

/** Reactive when read as properties, so do not destructure it. */
export type UsePullStateResult<TCollectionName extends string = string> = Readonly<
  PullStateSummary<TCollectionName>
>;
