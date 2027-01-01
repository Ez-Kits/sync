import type {
  BaseDBAdapter,
  CollectionConfigMap,
  CollectionNames,
  InferCheckpointMap,
  PendingWrites,
  SyncClient,
  SyncClientConfig,
} from "@ez-kits/sync-client-core";
import type { PullStateSummary, ScopedClientsOptions } from "@ez-kits/sync-client-core/bindings";
import type { ComponentType, ReactNode } from "react";

export interface CreateSyncClientReactResult<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
> {
  syncClient: SyncClient<C, DB, TCheckpoint>;
  /** Optional: without it, the hooks use `syncClient` as well. */
  SyncClientProvider: ComponentType<{
    children: ReactNode;
  }>;
  useSyncClient: () => SyncClient<C, DB, TCheckpoint>;
  useLiveQuery: UseLiveQuery<C, DB>;
  /** The client's pending (unpushed) writes, kept current; see `subscribePendingWrites`. */
  usePendingWrites: () => UsePendingWritesResult<CollectionNames<C>>;
  /**
   * The pull state of `collections` (default: every pulled one) combined, kept current; see
   * `subscribePullState`.
   */
  usePullState: <N extends CollectionNames<C>>(collections?: readonly N[]) => UsePullStateResult<N>;
}

export interface CreateSyncClientReactOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> extends SyncClientConfig<C, DB, TCheckpoint> {}

/**
 * Options of the scoped form: one client per scope (e.g. per signed-in user), built when
 * `SyncClientProvider` first renders that scope.
 */
export interface CreateScopedSyncClientReactOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> extends ScopedClientsOptions<C, DB, TCheckpoint> {}

export interface ScopedSyncClientProviderProps {
  /**
   * Which client to provide, e.g. the signed-in user's id. Changing it disposes the previous
   * scope's client and remounts `children`, so no component state crosses scopes.
   */
  scope: string;
  /** Rendered while the scope's database opens. Default: nothing. */
  fallback?: ReactNode;
  children: ReactNode;
}

export interface CreateScopedSyncClientReactResult<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
> {
  SyncClientProvider: ComponentType<ScopedSyncClientProviderProps>;
  useSyncClient: () => SyncClient<C, DB, TCheckpoint>;
  useLiveQuery: UseLiveQuery<C, DB>;
  /** The client's pending (unpushed) writes, kept current; see `subscribePendingWrites`. */
  usePendingWrites: () => UsePendingWritesResult<CollectionNames<C>>;
  /**
   * The pull state of `collections` (default: every pulled one) combined, kept current; see
   * `subscribePullState`.
   */
  usePullState: <N extends CollectionNames<C>>(collections?: readonly N[]) => UsePullStateResult<N>;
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
  collections?: TCollectionName[];
  /**
   * Reruns whenever the watched collections change. Need not be stable: the latest function
   * runs, and a new one alone does not start a new live query.
   */
  query: (db: DB["queryBuilder"], schema: DB["querySchema"]) => TResult | PromiseLike<TResult>;
  /**
   * Values `query` reads from the component (props, state), like `useEffect` dependencies.
   * When one changes, the live query restarts and reruns at once; otherwise the new value is
   * only used on the next change of the watched collections.
   */
  deps?: readonly unknown[];
  /**
   * Whether two results are the same, so the later one does not re-render. Need not be stable.
   * Default: `deepEqual`.
   */
  isEqual?: (previous: TResult, next: TResult) => boolean;
}

export interface UseLiveQueryResult<TResult> {
  /** The last successful result: kept when a run fails, and while new `deps` load. */
  data: TResult | undefined;
  /** `true` until the first answer, and again after `deps` change. Not while it reruns. */
  isPending: boolean;
  /** Why the last run failed; cleared by the next success or a `deps` change. */
  error: Error | undefined;
}

export interface UsePendingWritesResult<
  TCollectionName extends string = string,
> extends PendingWrites<TCollectionName> {
  /** `true` until the outbox was first read; the counts are 0 until then. */
  isPending: boolean;
}

export interface UsePullStateResult<
  TCollectionName extends string = string,
> extends PullStateSummary<TCollectionName> {}
