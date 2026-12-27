import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";

export const dbStorage = createSqlJsDBStorage({
  key: "demo-database-schema",
  worker: () =>
    new Worker(new URL("./where-to-run-migrations/src/db/worker.ts", import.meta.url), {
      type: "module",
    }),
});
