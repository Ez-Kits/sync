import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  destroyPGliteDatabase,
  openPGliteEngine,
  type PGliteEngineOptions,
} from "@ez-kits/sync-client-storage-pglite/worker";
import { migrate } from "./migrations.ts";

// Every tab starts this worker; only the leader tab's worker opens the database.
startDBStorageWorker<PGliteEngineOptions>({
  open: async (options) => {
    const engine = await openPGliteEngine(options);
    await migrate(engine);
    return engine;
  },
  // Lets `client.destroy()` delete the database.
  destroy: destroyPGliteDatabase,
});
