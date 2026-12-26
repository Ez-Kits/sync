import { createSqliteWasmDBStorage } from "@ez-kits/sync-client-storage-sqlite-wasm";

export const dbStorage = createSqliteWasmDBStorage({
  // Tabs with the same key share one database.
  key: "example-client-storage-sqlite-wasm",
  engineOptions: {
    // The file inside the OPFS pool. Use vfs: "memory" for an in-memory database.
    filename: "/example-client-storage-sqlite-wasm.sqlite3",
    // One pool per app on an origin: the pool has a single holder.
    poolName: "example-client-storage-sqlite-wasm",
  },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
