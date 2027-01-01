import type {
  BaseDBAdapter,
  CollectionConfigMap,
  InferCheckpointMap,
  SyncClient,
} from "@ez-kits/sync-client-core";
import { createSyncClient } from "@ez-kits/sync-client-core";
import { createScopedClients } from "@ez-kits/sync-client-core/bindings";
import { getContext, type Component } from "svelte";
import { createFunctions } from "./functions.svelte.js";
import ScopeProvider from "./ScopeProvider.svelte";
import type {
  CreateScopedSyncClientSvelteOptions,
  CreateScopedSyncClientSvelteResult,
  CreateSyncClientSvelteOptions,
  CreateSyncClientSvelteResult,
  ScopedSyncClientProviderProps,
} from "./types.js";

export type * from "./types.js";

/** One client for the whole app, created now. The functions need no provider. */
export function createSyncClientSvelte<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
>(
  options: CreateSyncClientSvelteOptions<C, DB, TCheckpoint>,
): CreateSyncClientSvelteResult<C, DB, TCheckpoint> {
  const syncClient = createSyncClient<C, DB, TCheckpoint>(options);
  return { syncClient, ...createFunctions(() => syncClient) };
}

/**
 * One client per scope (e.g. per signed-in user), each with its own database and sync
 * adapter from `createConfig(scope)`. `<SyncClientProvider scope={uid}>` opens the scope's
 * client once its database is ready, and disposes the previous one when the scope changes.
 */
export function createScopedSyncClientSvelte<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint = InferCheckpointMap<C>,
>(
  options: CreateScopedSyncClientSvelteOptions<C, DB, TCheckpoint>,
): CreateScopedSyncClientSvelteResult<C, DB, TCheckpoint> {
  const contextKey = Symbol("SyncClient");
  const clients = createScopedClients(options);

  // A component is a function of its props, which Svelte passes as getters. Keep them getters.
  const SyncClientProvider: Component<ScopedSyncClientProviderProps> = (internals, props) =>
    ScopeProvider(internals, {
      clients,
      contextKey,
      get scope() {
        return props.scope;
      },
      get fallback() {
        return props.fallback;
      },
      get children() {
        return props.children;
      },
    });

  function useSyncClient(): SyncClient<C, DB, TCheckpoint> {
    const client = getContext<SyncClient<C, DB, TCheckpoint> | undefined>(contextKey);
    if (!client) {
      throw new Error(
        "useSyncClient must be used within the createScopedSyncClientSvelte SyncClientProvider",
      );
    }
    return client;
  }

  return { SyncClientProvider, ...createFunctions(useSyncClient) };
}
