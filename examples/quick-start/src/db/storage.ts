import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";

export const dbStorage = createSqlJsDBStorage({
  // Every tab that uses the same key shares the same database.
  key: "my-todos",
  // Where sql.js saves the database between visits. Leave it out for an in-memory database.
  engineOptions: { indexedDBName: "my-todos-db" },
  worker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
});
