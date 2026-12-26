import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  destroySqliteWasmDatabase,
  openSqliteWasmEngine,
  type SqliteWasmEngineOptions,
} from "@ez-kits/sync-client-storage-sqlite-wasm/worker";
import { migrate } from "./migrations.ts";

// Every tab starts this worker; only the leader tab's worker opens the database.
startDBStorageWorker<SqliteWasmEngineOptions>({
  open: async (options) => {
    const engine = await openSqliteWasmEngine(options);
    await migrate(engine);
    return engine;
  },
  // Lets `client.destroy()` delete the database.
  destroy: destroySqliteWasmDatabase,
});
