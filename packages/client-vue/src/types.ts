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
import type { ComputedRef, MaybeRefOrGetter, ShallowRef, VNodeChild } from "vue";

export interface CreateSyncClientVueOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> extends SyncClientConfig<C, DB, TCheckpoint> {}

export interface SyncClientVueFunctions<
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
   * `subscribePullState`. A ref or a function follows names that change.
   */
  usePullState: <N extends CollectionNames<C>>(
    collections?: MaybeRefOrGetter<readonly N[] | undefined>,
  ) => UsePullStateResult<N>;
}

export interface CreateSyncClientVueResult<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
> extends SyncClientVueFunctions<C, DB, TCheckpoint> {
  /** The client itself. Use it anywhere, also outside components. */
  syncClient: SyncClient<C, DB, TCheckpoint>;
}

/**
 * Options of the scoped form: one client per scope (e.g. per signed-in user), built when
 * `SyncClientProvider` first renders that scope.
 */
export interface CreateScopedSyncClientVueOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> extends ScopedClientsOptions<C, DB, TCheckpoint> {}

export interface CreateScopedSyncClientVueResult<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
> extends SyncClientVueFunctions<C, DB, TCheckpoint> {
  SyncClientProvider: ScopedSyncClientProvider;
}

export interface ScopedSyncClientProviderProps {
  /**
   * Which client to provide, e.g. the signed-in user's id. Changing it disposes the previous
   * scope's client and remounts the default slot, so no component state crosses scopes.
   */
  scope: string;
}

/** The component type of the scoped provider, with its props and slots. */
export type ScopedSyncClientProvider = new () => {
  $props: ScopedSyncClientProviderProps;
  $slots: {
    default?: () => VNodeChild;
    /** Rendered while the scope's database opens. Default: nothing. */
    fallback?: () => VNodeChild;
  };
};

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
   * Rerun when these change. Default: on any change. A ref or a function follows names that
   * change.
   */
  collections?: MaybeRefOrGetter<TCollectionName[] | undefined>;
  /**
   * Reruns whenever the watched collections change. A ref, a prop or other reactive state
   * that it reads before its first `await` is tracked: when it changes, the query reruns at once.
   */
  query: (db: DB["queryBuilder"], schema: DB["querySchema"]) => TResult | PromiseLike<TResult>;
  /** Whether two results are the same, so the later one updates nothing. Default: `deepEqual`. */
  isEqual?: (previous: TResult, next: TResult) => boolean;
}

export interface UseLiveQueryResult<TResult> {
  /** The last successful result: kept when a run fails, and while changed inputs load. */
  data: Readonly<ShallowRef<TResult | undefined>>;
  /** `true` until the first answer, and again after an input changed. Not while it reruns. */
  isPending: Readonly<ShallowRef<boolean>>;
  /** Why the last run failed; cleared by the next success or a changed input. */
  error: Readonly<ShallowRef<Error | undefined>>;
}

/** Each field as a ref, so the result can be destructured. */
export type ComputedRefs<T> = { readonly [K in keyof T]: ComputedRef<T[K]> };

export type UsePendingWritesResult<TCollectionName extends string = string> = ComputedRefs<
  PendingWrites<TCollectionName> & {
    /** `true` until the outbox was first read; the counts are 0 until then. */
    isPending: boolean;
  }
>;

export type UsePullStateResult<TCollectionName extends string = string> = ComputedRefs<
  PullStateSummary<TCollectionName>
>;
