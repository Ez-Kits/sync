import { createPGliteDBStorage } from "@ez-kits/sync-client-storage-pglite";

export const dbStorage = createPGliteDBStorage({
  // Tabs with the same key share one database.
  key: "example-client-storage-pglite",
  // Leave engineOptions out for an in-memory database.
  engineOptions: { dataDir: "idb://example-client-storage-pglite" },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
