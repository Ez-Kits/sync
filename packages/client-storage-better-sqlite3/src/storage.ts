import {
  createLocalDBStorage,
  type DBStorage,
  type LocalDBStorageOptions,
} from "@ez-kits/sync-client-core";
import {
  type BetterSqlite3Engine,
  type BetterSqlite3EngineOptions,
  destroyBetterSqlite3Database,
  openBetterSqlite3Engine,
} from "./engine";

export interface BetterSqlite3DBStorageOptions
  extends BetterSqlite3EngineOptions, Pick<LocalDBStorageOptions, "key" | "transactionTimeoutMs"> {
  /** Create or upgrade your own tables. Runs on every open, before the first query. */
  migrate?: (engine: BetterSqlite3Engine) => void | Promise<void>;
}

/**
 * SQLite storage for one Node.js process, such as a script, a server or Electron's main
 * process. This process always leads; open a database file from one storage at a time.
 */
export function createBetterSqlite3DBStorage(
  options: BetterSqlite3DBStorageOptions = {},
): DBStorage {
  const { key, transactionTimeoutMs, migrate, ...engineOptions } = options;
  return createLocalDBStorage({
    dialect: "sqlite",
    key,
    transactionTimeoutMs,
    open: async () => {
      const engine = await openBetterSqlite3Engine(engineOptions);
      try {
        await migrate?.(engine);
      } catch (error) {
        await engine.close();
        throw error;
      }
      return engine;
    },
    destroy: () => destroyBetterSqlite3Database(engineOptions),
  });
}
