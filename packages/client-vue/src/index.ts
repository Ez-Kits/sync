import type {
  BaseDBAdapter,
  CollectionConfigMap,
  CollectionNames,
  InferCheckpointMap,
  PendingWrites,
  SyncClient,
} from "@ez-kits/sync-client-core";
import { createSyncClient } from "@ez-kits/sync-client-core";
import {
  createScopedClients,
  observeLiveQuery,
  summarizePullState,
  type TrackReads,
} from "@ez-kits/sync-client-core/bindings";
import {
  computed,
  defineComponent,
  h,
  inject,
  onScopeDispose,
  provide,
  shallowRef,
  toValue,
  watch,
  watchEffect,
  type InjectionKey,
  type MaybeRefOrGetter,
  type PropType,
} from "vue";
import type {
  ComputedRefs,
  CreateScopedSyncClientVueOptions,
  CreateScopedSyncClientVueResult,
  CreateSyncClientVueOptions,
  CreateSyncClientVueResult,
  ScopedSyncClientProvider,
  SyncClientVueFunctions,
  UseLiveQueryOptions,
  UseLiveQueryResult,
  UsePendingWritesResult,
  UsePullStateResult,
} from "./types.ts";

export type * from "./types.ts";

/** One client for the whole app, created now. The composables need no provider. */
export function createSyncClientVue<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
>(
  options: CreateSyncClientVueOptions<C, DB, TCheckpoint>,
): CreateSyncClientVueResult<C, DB, TCheckpoint> {
  const syncClient = createSyncClient<C, DB, TCheckpoint>(options);
  return { syncClient, ...createComposables(() => syncClient) };
}

/**
 * One client per scope (e.g. per signed-in user), each with its own database and sync
 * adapter from `createConfig(scope)`. `<SyncClientProvider :scope="uid">` opens the scope's
 * client once its database is ready, and disposes the previous one when the scope changes.
 */
export function createScopedSyncClientVue<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
>(
  options: CreateScopedSyncClientVueOptions<C, DB, TCheckpoint>,
): CreateScopedSyncClientVueResult<C, DB, TCheckpoint> {
  type Client = SyncClient<C, DB, TCheckpoint>;
  const clientKey: InjectionKey<Client> = Symbol("SyncClient");
  const clients = createScopedClients(options);

  const ScopedClient = defineComponent({
    name: "ScopedSyncClient",
    props: { client: { type: Object as PropType<Client>, required: true } },
    setup(props, { slots }) {
      provide(clientKey, props.client);
      return () => slots.default?.();
    },
  });

  const SyncClientProvider = defineComponent({
    name: "SyncClientProvider",
    props: { scope: { type: String, required: true } },
    setup(props, { slots }) {
      const opened = shallowRef<
        { scope: string; client: Client } | { scope: string; error: unknown }
      >();
      watch(
        () => props.scope,
        (scope, _previous, onCleanup) => {
          let active = true;
          const lease = clients.acquire(scope);
          lease.client.then(
            (client) => {
              if (active) opened.value = { scope, client };
            },
            (error: unknown) => {
              if (active) opened.value = { scope, error };
            },
          );
          onCleanup(() => {
            active = false;
            // This client closes now, so it must not show if its scope comes back.
            opened.value = undefined;
            lease.release();
          });
        },
        { immediate: true },
      );

      return () => {
        // Until the new scope opens, render nothing of the previous one.
        if (opened.value?.scope !== props.scope) return slots.fallback?.();
        if ("error" in opened.value) throw opened.value.error;
        return h(
          ScopedClient,
          { key: props.scope, client: opened.value.client },
          { default: slots.default },
        );
      };
    },
  });

  function useSyncClient(): Client {
    const client = inject(clientKey, undefined);
    if (!client) {
      throw new Error(
        "useSyncClient must be used within the createScopedSyncClientVue SyncClientProvider",
      );
    }
    return client;
  }

  return {
    SyncClientProvider: SyncClientProvider as unknown as ScopedSyncClientProvider,
    ...createComposables(useSyncClient),
  };
}

function createComposables<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
>(useSyncClient: () => SyncClient<C, DB, TCheckpoint>): SyncClientVueFunctions<C, DB, TCheckpoint> {
  function useLiveQuery<TResult>(
    options: UseLiveQueryOptions<CollectionNames<C>, DB, TResult>,
  ): UseLiveQueryResult<TResult> {
    const data = shallowRef<TResult>();
    const isPending = shallowRef(true);
    const error = shallowRef<Error>();
    const stop = observeLiveQuery(useSyncClient(), {
      ...options,
      collections: () => toValue(options.collections),
      track,
      onState: (state) => {
        data.value = state.data;
        isPending.value = state.isPending;
        error.value = state.error;
      },
    });
    onScopeDispose(stop);
    return { data, isPending, error };
  }

  function usePendingWrites(): UsePendingWritesResult<CollectionNames<C>> {
    const pending = shallowRef<PendingWrites<CollectionNames<C>>>();
    onScopeDispose(useSyncClient().subscribePendingWrites((next) => (pending.value = next)));
    return computedRefs(
      () =>
        pending.value
          ? { ...pending.value, isPending: false }
          : { total: 0, rejected: 0, byCollection: {}, isPending: true },
      ["total", "rejected", "byCollection", "isPending"],
    );
  }

  function usePullState<N extends CollectionNames<C>>(
    collections?: MaybeRefOrGetter<readonly N[] | undefined>,
  ): UsePullStateResult<N> {
    const client = useSyncClient();
    const state = shallowRef(client.getPullState());
    onScopeDispose(client.subscribePullState((next) => (state.value = next)));
    return computedRefs(
      () => summarizePullState(state.value, () => toValue(collections)),
      ["available", "caughtUp", "hasRemoteData", "progress", "collections"],
    );
  }

  return { useSyncClient, useLiveQuery, usePendingWrites, usePullState };
}

const track: TrackReads = (read, changed) => {
  let tracking = false;
  return watchEffect(() => {
    if (tracking) return changed();
    tracking = true;
    read();
  });
};

/** A ref for each of `keys`, which must name every field that `read` returns. */
function computedRefs<T extends object>(read: () => T, keys: (keyof T)[]): ComputedRefs<T> {
  const source = computed(read);
  return Object.fromEntries(
    keys.map((key) => [key, computed(() => source.value[key])]),
  ) as ComputedRefs<T>;
}
