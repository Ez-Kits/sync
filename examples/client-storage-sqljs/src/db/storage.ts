import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";

export const dbStorage = createSqlJsDBStorage({
  // Tabs with the same key share one database.
  key: "example-client-storage-sqljs",
  // Leave engineOptions out for an in-memory database.
  engineOptions: { indexedDBName: "example-client-storage-sqljs" },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
