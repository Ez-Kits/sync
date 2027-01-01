import type {
  BaseDBAdapter,
  CollectionConfigMap,
  CollectionNames,
  PendingWrites,
  SyncClient,
} from "@ez-kits/sync-client-core";
import {
  observeLiveQuery,
  summarizePullState,
  type LiveQueryState,
  type TrackReads,
} from "@ez-kits/sync-client-core/bindings";
import { untrack } from "svelte";
import type {
  SyncClientSvelteFunctions,
  UseLiveQueryOptions,
  UseLiveQueryResult,
  UsePendingWritesResult,
  UsePullStateResult,
} from "./types.js";

export function createFunctions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
>(
  useSyncClient: () => SyncClient<C, DB, TCheckpoint>,
): SyncClientSvelteFunctions<C, DB, TCheckpoint> {
  function useLiveQuery<TResult>(
    options: UseLiveQueryOptions<CollectionNames<C>, DB, TResult>,
  ): UseLiveQueryResult<TResult> {
    const client = useSyncClient();
    let state = $state.raw<LiveQueryState<TResult>>({
      data: undefined,
      isPending: true,
      error: undefined,
    });
    const data = $derived(state.data);
    $effect(() =>
      observeLiveQuery(client, { ...options, track, onState: (next) => (state = next) }),
    );
    return {
      get data() {
        return data;
      },
      get isPending() {
        return state.isPending;
      },
      get error() {
        return state.error;
      },
    };
  }

  function usePendingWrites(): UsePendingWritesResult<CollectionNames<C>> {
    const client = useSyncClient();
    let pending = $state.raw<PendingWrites<CollectionNames<C>>>();
    $effect(() => client.subscribePendingWrites((next) => (pending = next)));
    return {
      get total() {
        return pending?.total ?? 0;
      },
      get rejected() {
        return pending?.rejected ?? 0;
      },
      get byCollection() {
        return pending?.byCollection ?? {};
      },
      get isPending() {
        return pending === undefined;
      },
    };
  }

  function usePullState<N extends CollectionNames<C>>(
    collections?: readonly N[] | (() => readonly N[] | undefined),
  ): UsePullStateResult<N> {
    const client = useSyncClient();
    let state = $state.raw(client.getPullState());
    $effect(() => client.subscribePullState((next) => (state = next)));
    const summary = $derived(summarizePullState(state, collections));
    return {
      get available() {
        return summary.available;
      },
      get caughtUp() {
        return summary.caughtUp;
      },
      get hasRemoteData() {
        return summary.hasRemoteData;
      },
      get progress() {
        return summary.progress;
      },
      get collections() {
        return summary.collections;
      },
    };
  }

  return { useSyncClient, useLiveQuery, usePendingWrites, usePullState };
}

const track: TrackReads = (read, changed) =>
  $effect.root(() => {
    let tracking = false;
    // Inside a root this runs at once, and again when something it read changes.
    $effect.pre(() => {
      if (tracking) return untrack(changed);
      tracking = true;
      read();
    });
  });
