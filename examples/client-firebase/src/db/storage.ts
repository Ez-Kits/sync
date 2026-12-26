import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";

/**
 * Pretend to be another device: `?device=b` opens a separate local database, as a second
 * browser or phone would. Tabs of the same device share one database.
 */
export const device = new URLSearchParams(location.search).get("device") ?? "a";

export const dbStorage = createSqlJsDBStorage({
  // Tabs with the same key share one database.
  key: `example-client-firebase-${device}`,
  // Saved to IndexedDB after every commit.
  engineOptions: { indexedDBName: `example-client-firebase-${device}` },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
