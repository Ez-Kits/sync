import { createSyncClient, type SyncClient } from "./client.ts";
import type { SyncClientConfig } from "./types.ts";

interface Entry {
  client: Promise<SyncClient>;
  users: number;
  closeTimer?: ReturnType<typeof setTimeout>;
}

export interface ScopedClientLease {
  /** Resolves once the scope's database is open, and rejects if it cannot be. */
  client: Promise<SyncClient>;
  release: () => void;
}

/**
 * One client per scope, shared by every provider that shows it. It is closed a tick after the last
 * one lets go, so a remount uses it again. A scope that is opened again waits until its previous
 * client has closed the file. The web packages do the same in `@ez-kits/sync-client-core/bindings`.
 */
export function createScopedClients(createConfig: (scope: string) => SyncClientConfig) {
  const entries = new Map<string, Entry>();
  /** When the last client of a scope closed its file. */
  const closed = new Map<string, Promise<void>>();

  async function open(scope: string): Promise<SyncClient> {
    await closed.get(scope);
    const client = createSyncClient(createConfig(scope));
    try {
      await client.ready;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
    return client;
  }

  function close(scope: string, entry: Entry): void {
    entries.delete(scope);
    closed.set(
      scope,
      entry.client.then((client) => client.close()).catch(() => undefined),
    );
  }

  return function acquire(scope: string): ScopedClientLease {
    const entry = entries.get(scope) ?? { client: open(scope), users: 0 };
    entries.set(scope, entry);
    clearTimeout(entry.closeTimer);
    entry.users++;
    return {
      client: entry.client,
      release: () => {
        if (--entry.users === 0) entry.closeTimer = setTimeout(() => close(scope, entry), 0);
      },
    };
  };
}
