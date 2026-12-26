import type { DBExecutor } from "@ez-kits/sync-client-core";

/** EzSync creates its own `ez_sync_*` tables; the app creates its own. Keep this in step with entities.ts; do not use TypeORM's `synchronize`. */
export async function migrate(db: DBExecutor): Promise<void> {
  await db.exec({
    sql: `CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL
    )`,
    params: [],
    method: "run",
  });
}
