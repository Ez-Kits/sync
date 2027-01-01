import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  destroySqlJsDatabase,
  openSqlJsEngine,
  type SqlJsEngineOptions,
} from "@ez-kits/sync-client-storage-sqljs/worker";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { migrate } from "./migrations";

startDBStorageWorker<SqlJsEngineOptions>({
  // Runs only in the leader's worker.
  open: async (options) => {
    const engine = await openSqlJsEngine({ ...options, wasmUrl });
    await migrate(engine);
    return engine;
  },
  // Lets `client.destroy()` delete the database, e.g. on sign-out.
  destroy: destroySqlJsDatabase,
});
