import { createWaSqliteDBStorage } from "@ez-kits/sync-client-storage-wa-sqlite";

// Pick the file system with ?vfs=indexeddb (or opfs, the default). The two do not share data.
const vfs = new URLSearchParams(location.search).get("vfs") === "indexeddb" ? "indexeddb" : "opfs";

export const dbStorage = createWaSqliteDBStorage({
  // Tabs with the same key share one database.
  key: `example-client-storage-wa-sqlite-${vfs}`,
  // The OPFS file, or the IndexedDB database name.
  engineOptions: { filename: "example-client-storage-wa-sqlite.sqlite3", vfs },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
