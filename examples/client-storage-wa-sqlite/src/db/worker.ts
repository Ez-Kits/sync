import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  destroyWaSqliteDatabase,
  openWaSqliteEngine,
  type WaSqliteEngineOptions,
} from "@ez-kits/sync-client-storage-wa-sqlite/worker";
import { migrate } from "./migrations.ts";

// Every tab starts this worker; only the leader tab's worker opens the database.
startDBStorageWorker<WaSqliteEngineOptions>({
  open: async (options) => {
    const engine = await openWaSqliteEngine(options);
    await migrate(engine);
    return engine;
  },
  // Lets `client.destroy()` delete the database.
  destroy: destroyWaSqliteDatabase,
});
