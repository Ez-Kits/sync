import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createSyncClient, type LiveQuery, type SyncClient } from "./client.ts";
import { createScopedClients } from "./scoped-clients.ts";
import type { LiveResult } from "./store.ts";
import type { PullState, RowKey, SyncClientConfig, SyncCollection } from "./types.ts";

export type { LiveResult };

export interface UseLiveQueryOptions<Result> extends LiveQuery<Result> {
  /**
   * The values that `query` uses from the component, as for `useEffect`: when one changes, the
   * query starts over.
   */
  deps?: readonly unknown[];
}

export interface SyncClientHooks {
  /** The client itself, such as to write. */
  useSyncClient: () => SyncClient;
  /**
   * Every row of a collection, rendered again when one changes, in the order of their keys as
   * text. A row that did not change stays the same object, so a memoized list item does not render
   * again.
   */
  useRows: <Row extends object>(collection: SyncCollection<Row>) => LiveResult<Row[]>;
  /** The row with this key; `data` is `undefined` while there is none. */
  useRow: <Row extends object>(
    collection: SyncCollection<Row>,
    key: RowKey<Row>,
  ) => LiveResult<Row | undefined>;
  /**
   * The result of a query, read again after each change to one of its `collections`. A row that
   * did not change stays the same object if it is still at the same place.
   *
   * ```tsx
   * const { data = [] } = useLiveQuery({
   *   collections: [todos],
   *   query: (client) => client.query<Todo>("SELECT * FROM todos WHERE listId = ?", [listId]),
   *   deps: [listId],
   * });
   * ```
   */
  useLiveQuery: <Result>(options: UseLiveQueryOptions<Result>) => LiveResult<Result>;
  /** How far a collection's download is, such as for a loading screen. */
  usePullState: (collection: SyncCollection<any>) => PullState;
  /** How many writes the server has not taken yet, also those it refused. 0 until known. */
  usePendingWrites: () => number;
}

export interface CreateSyncClientReactNativeResult extends SyncClientHooks {
  /** The client itself. Use it anywhere, also outside components. */
  syncClient: SyncClient;
}

export interface CreateScopedSyncClientReactNativeOptions {
  /**
   * The whole config of a scope's client, with a `database` of its own. Called each time a scope
   * is opened, never while its previous client is still closing.
   */
  createConfig: (scope: string) => SyncClientConfig;
}

export interface ScopedSyncClientProviderProps {
  /**
   * Which client to provide, such as the signed-in user's id. Changing it closes the client of the
   * previous scope and mounts `children` again, so no component state crosses scopes.
   */
  scope: string;
  /** Rendered while the scope's database opens. Default: nothing. */
  fallback?: ReactNode;
  children: ReactNode;
}

export interface CreateScopedSyncClientReactNativeResult extends SyncClientHooks {
  SyncClientProvider: (props: ScopedSyncClientProviderProps) => ReactNode;
}

/**
 * Open one client for the whole app, with the hooks that use it. They need no provider. It does
 * not sync until `start` or `syncWhileVisible`.
 */
export function createSyncClientReactNative(
  config: SyncClientConfig,
): CreateSyncClientReactNativeResult {
  const syncClient = createSyncClient(config);
  return { syncClient, ...createHooks(() => syncClient) };
}

/**
 * One client per scope, such as per signed-in user, each with its own database from
 * `createConfig(scope)`. `<SyncClientProvider scope={userId}>` opens the scope's client, and closes
 * the previous one when the scope changes.
 */
export function createScopedSyncClientReactNative({
  createConfig,
}: CreateScopedSyncClientReactNativeOptions): CreateScopedSyncClientReactNativeResult {
  const ClientContext = createContext<SyncClient | null>(null);
  const acquire = createScopedClients(createConfig);

  function SyncClientProvider({ scope, fallback = null, children }: ScopedSyncClientProviderProps) {
    const [opened, setOpened] = useState<{ scope: string; client?: SyncClient; error?: unknown }>();

    useEffect(() => {
      let isActive = true;
      const lease = acquire(scope);
      lease.client.then(
        (client) => {
          if (isActive) setOpened({ scope, client });
        },
        (error: unknown) => {
          if (isActive) setOpened({ scope, error });
        },
      );
      return () => {
        isActive = false;
        // This client may close now, so it must not show when the scope comes back.
        setOpened(undefined);
        lease.release();
      };
    }, [scope]);

    // Until the new scope opens, render nothing of the previous one.
    if (opened?.scope !== scope) return fallback;
    if (!opened.client) throw opened.error;
    return createElement(
      ClientContext.Provider,
      { value: opened.client },
      createElement(Fragment, { key: scope }, children),
    );
  }

  function useSyncClient(): SyncClient {
    const client = useContext(ClientContext);
    if (!client) {
      throw new Error(
        "useSyncClient must be used within the createScopedSyncClientReactNative SyncClientProvider",
      );
    }
    return client;
  }

  return { SyncClientProvider, ...createHooks(useSyncClient) };
}

function createHooks(useSyncClient: () => SyncClient): SyncClientHooks {
  return {
    useSyncClient,

    useRows(collection) {
      const { liveRows } = useSyncClient().collection(collection);
      return useSyncExternalStore(liveRows.watch, liveRows.get);
    },

    useRow(collection, key) {
      const live = useSyncClient().collection(collection).liveRowOf(key);
      return useSyncExternalStore(live.watch, live.get);
    },

    useLiveQuery({ collections, query, deps = [] }) {
      const client = useSyncClient();
      const latest = useRef(query);
      latest.current = query;
      const names = collections?.map(({ name }) => name).join();
      const live = useMemo(
        () => client.liveStoreOf({ collections, query: (one) => latest.current(one) }),
        [client, names, ...deps],
      );
      return useSyncExternalStore(live.watch, live.get);
    },

    usePullState(collection) {
      const { pullStore } = useSyncClient().collection(collection);
      return useSyncExternalStore(pullStore.subscribe, pullStore.get);
    },

    usePendingWrites() {
      const { pendingStore } = useSyncClient();
      return useSyncExternalStore(pendingStore.watch, pendingStore.get).data ?? 0;
    },
  };
}
