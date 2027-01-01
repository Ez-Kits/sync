import type { CollectionConfigMap } from "../collection";
import type { BaseDBAdapter } from "../db-adapter";
import { createSyncClient, type SyncClient, type SyncClientConfig } from "../sync-client";

export interface ScopedClientsOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
> {
  /**
   * Build the whole client config of a scope: its own `DBStorage` (a storage `key` and a
   * database name per scope) and its own sync adapter (e.g. a per-user path). Called once
   * each time a scope is opened, never while the previous client of the same scope is still
   * closing, so both never hold one database at once.
   */
  createConfig: (scope: string) => SyncClientConfig<C, DB, TCheckpoint>;
}

interface Entry<T> {
  client: Promise<T>;
  refs: number;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

export interface ScopedClientLease<T> {
  /** Resolves once the scope's database is ready; rejects when it cannot open. */
  client: Promise<T>;
  release: () => void;
}

/**
 * One client per scope, shared by every provider rendering that scope. A client is disposed
 * a tick after its last provider lets go, so a remount reuses it; a scope opened
 * again waits for its previous client to finish closing.
 */
export function createScopedClients<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
>({ createConfig }: ScopedClientsOptions<C, DB, TCheckpoint>) {
  type Client = SyncClient<C, DB, TCheckpoint>;
  const entries = new Map<string, Entry<Client>>();
  const closing = new Map<string, Promise<void>>();

  async function open(scope: string): Promise<Client> {
    return (closing.get(scope) ?? Promise.resolve()).then(async () => {
      const config = createConfig(scope);
      const client = createSyncClient<C, DB, TCheckpoint>(config);
      try {
        await config.dbAdapter.dbStorage.ready;
      } catch (error) {
        await client.dispose().catch(() => undefined);
        throw error;
      }
      return client;
    });
  }

  function dispose(scope: string, entry: Entry<Client>): void {
    entries.delete(scope);
    const done = entry.client.then(
      (client) => client.dispose(),
      () => undefined,
    );
    const settled = done.catch(() => undefined);
    closing.set(scope, settled);
    void settled.then(() => {
      if (closing.get(scope) === settled) closing.delete(scope);
    });
  }

  return {
    acquire(scope: string): ScopedClientLease<Client> {
      let entry = entries.get(scope);
      if (entry) {
        clearTimeout(entry.releaseTimer);
        entry.releaseTimer = undefined;
        entry.refs++;
      } else {
        entry = { client: open(scope), refs: 1 };
        entry.client.catch(() => undefined);
        entries.set(scope, entry);
      }
      const owned = entry;
      let released = false;
      return {
        client: owned.client,
        release: () => {
          if (released) return;
          released = true;
          if (--owned.refs > 0) return;
          // A new lease of the scope clears the timer, so it only fires for an unused entry.
          owned.releaseTimer = setTimeout(() => dispose(scope, owned), 0);
        },
      };
    },
  };
}
