import {
  createWorkerDBStorage,
  type DBEngine,
  type DBEngineFactory,
  type DBStorage,
  type DBStorageWorkerScope,
  type MessageEndpoint,
  startDBStorageWorker,
  type WorkerDBStorageOptions,
} from "@ez-kits/sync-client-core";
import { destroyTauriDatabase, openTauriEngine, type TauriEngineOptions } from "./engine";

export interface TauriDBStorageOptions
  extends
    TauriEngineOptions,
    Pick<WorkerDBStorageOptions, "key" | "requestTimeoutMs" | "transactionTimeoutMs"> {
  /**
   * Create or upgrade your own tables. Runs whenever a window takes the lead, before its first
   * query.
   */
  migrate?: (engine: DBEngine) => void | Promise<void>;
}

/**
 * Native SQLite storage for a Tauri app. Every window of the app creates it with the same
 * options; one of them leads and opens the file, and the others reach it through that window.
 */
export function createTauriDBStorage(options: TauriDBStorageOptions): DBStorage {
  const { filename, key = filename, migrate, ...timeouts } = options;
  return createWorkerDBStorage({
    ...timeouts,
    dialect: "sqlite",
    key,
    worker: () =>
      serveInPage({
        open: async () => {
          const engine = await openTauriEngine({ filename });
          try {
            await migrate?.(engine);
          } catch (error) {
            await engine.close();
            throw error;
          }
          return engine;
        },
        destroy: () => destroyTauriDatabase({ filename }),
      }),
  });
}

/**
 * Run the storage worker in the page itself. The SQL runs in the app's Rust process, so there
 * is no work to move off the page's thread.
 */
function serveInPage(engine: DBEngineFactory): MessageEndpoint {
  const page: MessageEndpoint = {
    onmessage: null,
    postMessage: (message) => deliver(scope, message),
  };
  const scope: DBStorageWorkerScope = {
    onmessage: null,
    postMessage: (message) => deliver(page, message),
    navigator,
    BroadcastChannel,
  };
  startDBStorageWorker(engine, scope);
  return page;
}

/** Later, as between threads: neither side expects an answer while it sends. */
function deliver(to: MessageEndpoint, data: unknown): void {
  queueMicrotask(() => to.onmessage?.({ data } as MessageEvent));
}
