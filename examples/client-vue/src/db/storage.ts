import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";

export const dbStorage = createSqlJsDBStorage({
  // Tabs with the same key share one database.
  key: "example-client-vue",
  // Saved to IndexedDB after every commit.
  engineOptions: { indexedDBName: "example-client-vue" },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
