import type { DBExecutor } from "@ez-kits/sync-client-core";

export async function migrate(db: DBExecutor): Promise<void> {
  await db.exec({
    sql: `CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT FALSE,
      "updatedAt" BIGINT NOT NULL
    )`,
    params: [],
    method: "run",
  });
}
