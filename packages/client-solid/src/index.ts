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
} from "@ez-kits/sync-client-core/bindings";
import {
  createComponent,
  createContext,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  NotReadyError,
  onCleanup,
  runWithOwner,
  Show,
  useContext,
  type Element,
} from "solid-js";
import type {
  CreateScopedSyncClientSolidOptions,
  CreateScopedSyncClientSolidResult,
  CreateSyncClientSolidOptions,
  CreateSyncClientSolidResult,
  ScopedSyncClientProviderProps,
  SyncClientSolidFunctions,
  UseLiveQueryOptions,
  UseLiveQueryResult,
  UsePendingWritesResult,
  UsePullStateResult,
} from "./types.ts";

export type * from "./types.ts";

/** One client for the whole app, created now. The primitives need no provider. */
export function createSyncClientSolid<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
>(
  options: CreateSyncClientSolidOptions<C, DB, TCheckpoint>,
): CreateSyncClientSolidResult<C, DB, TCheckpoint> {
  const syncClient = createSyncClient<C, DB, TCheckpoint>(options);
  return { syncClient, ...createPrimitives(() => syncClient) };
}

/**
 * One client per scope (e.g. per signed-in user), each with its own database and sync
 * adapter from `createConfig(scope)`. `<SyncClientProvider scope={uid()}>` opens the scope's
 * client once its database is ready, and disposes the previous one when the scope changes.
 */
export function createScopedSyncClientSolid<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
>(
  options: CreateScopedSyncClientSolidOptions<C, DB, TCheckpoint>,
): CreateScopedSyncClientSolidResult<C, DB, TCheckpoint> {
  type Client = SyncClient<C, DB, TCheckpoint>;
  const ClientContext = createContext<Client | null>(null);
  const clients = createScopedClients(options);

  function SyncClientProvider(props: ScopedSyncClientProviderProps) {
    const [opened, setOpened] = createSignal<
      { scope: string; client: Client } | { scope: string; error: unknown }
    >();
    createEffect(
      () => props.scope,
      (scope) => {
        let active = true;
        const lease = clients.acquire(scope);
        lease.client.then(
          (client) => {
            if (active) setOpened({ scope, client });
          },
          (error: unknown) => {
            if (active) setOpened({ scope, error });
          },
        );
        return () => {
          active = false;
          // This client closes now, so it must not show if its scope comes back.
          setOpened(undefined);
          lease.release();
        };
      },
    );
    const client = createMemo(() => {
      const current = opened();
      // Until the new scope opens, render nothing of the previous one.
      if (current?.scope !== props.scope) return undefined;
      if ("error" in current) throw current.error;
      return current.client;
    });

    return createComponent(KeyedShow<Client>, {
      get when() {
        return client();
      },
      keyed: true,
      get fallback() {
        return props.fallback;
      },
      children: (value: Client) =>
        createComponent(ClientContext, {
          value,
          get children() {
            return props.children;
          },
        }),
    });
  }

  function useSyncClient(): Client {
    const client = useContext(ClientContext);
    if (!client) {
      throw new Error(
        "useSyncClient must be used within the createScopedSyncClientSolid SyncClientProvider",
      );
    }
    return client;
  }

  return { SyncClientProvider, ...createPrimitives(useSyncClient) };
}

/** `<Show keyed>`, whose overloads `createComponent` cannot choose from. */
const KeyedShow = Show as <T>(props: {
  when: T | undefined;
  keyed: true;
  fallback?: Element;
  children: (value: T) => Element;
}) => Element;

function createPrimitives<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
>(
  useSyncClient: () => SyncClient<C, DB, TCheckpoint>,
): SyncClientSolidFunctions<C, DB, TCheckpoint> {
  function useLiveQuery<TResult>(
    options: UseLiveQueryOptions<CollectionNames<C>, DB, TResult>,
  ): UseLiveQueryResult<TResult> {
    const [data, setData] = createSignal<TResult>();
    const [isPending, setIsPending] = createSignal(true);
    const [error, setError] = createSignal<Error>();
    /** Why the current run could not finish yet: it read an async value that is not ready. */
    let notReady: NotReadyError | undefined;
    const read = <T>(get: () => T): T => {
      notReady = undefined;
      try {
        return get();
      } catch (error) {
        if (error instanceof NotReadyError) notReady = error;
        throw error;
      }
    };
    const { collections } = options;
    const owner = getOwner();
    const stop = observeLiveQuery(useSyncClient(), {
      ...options,
      collections: typeof collections === "function" ? () => read(collections) : collections,
      query: (db, schema) => read(() => options.query(db, schema)),
      track: (read, changed) =>
        // Effect callbacks have no owner, and `changed` runs in one.
        runWithOwner(owner, () =>
          createRoot((dispose) => {
            let tracking = false;
            createEffect(
              () => {
                if (tracking) return true;
                tracking = true;
                read();
                // Solid runs this again once the value is ready.
                if (notReady) throw notReady;
                return false;
              },
              (isChange) => {
                if (isChange) changed();
              },
            );
            return dispose;
          }),
        ),
      onState: (state) => {
        if (state.error && state.error === notReady) return;
        setData(() => state.data);
        setIsPending(state.isPending);
        setError(state.error);
      },
    });
    onCleanup(stop);
    return {
      get data() {
        return data();
      },
      get isPending() {
        return isPending();
      },
      get error() {
        return error();
      },
    };
  }

  function usePendingWrites(): UsePendingWritesResult<CollectionNames<C>> {
    const [pending, setPending] = createSignal<PendingWrites<CollectionNames<C>>>();
    onCleanup(useSyncClient().subscribePendingWrites((next) => setPending(() => next)));
    return {
      get total() {
        return pending()?.total ?? 0;
      },
      get rejected() {
        return pending()?.rejected ?? 0;
      },
      get byCollection() {
        return pending()?.byCollection ?? {};
      },
      get isPending() {
        return pending() === undefined;
      },
    };
  }

  function usePullState<N extends CollectionNames<C>>(
    collections?: readonly N[] | (() => readonly N[] | undefined),
  ): UsePullStateResult<N> {
    const client = useSyncClient();
    // `subscribePullState` calls back at once, while the component is set up.
    const [state, setState] = createSignal(() => client.getPullState(), { ownedWrite: true });
    onCleanup(client.subscribePullState((next) => setState(() => next)));
    const summary = createMemo(() => summarizePullState(state(), collections));
    return {
      get available() {
        return summary().available;
      },
      get caughtUp() {
        return summary().caughtUp;
      },
      get hasRemoteData() {
        return summary().hasRemoteData;
      },
      get progress() {
        return summary().progress;
      },
      get collections() {
        return summary().collections;
      },
    };
  }

  return { useSyncClient, useLiveQuery, usePendingWrites, usePullState };
}
