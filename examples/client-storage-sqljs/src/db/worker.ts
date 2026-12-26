import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  destroySqlJsDatabase,
  openSqlJsEngine,
  type SqlJsEngineOptions,
} from "@ez-kits/sync-client-storage-sqljs/worker";
// Vite gives the URL of the .wasm file sql.js needs.
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { migrate } from "./migrations.ts";

// Every tab starts this worker; only the leader tab's worker opens the database.
startDBStorageWorker<SqlJsEngineOptions>({
  open: async (options) => {
    const engine = await openSqlJsEngine({ ...options, wasmUrl });
    await migrate(engine);
    return engine;
  },
  // Lets `client.destroy()` delete the database.
  destroy: destroySqlJsDatabase,
});
