import type { DBExecutor, DBStorage } from "@ez-kits/sync-client-core";

export interface OutboxEvent {
  id: string;
  type: string;
  collection: string;
  recordId: string;
  data: unknown;
}

/**
 * The pending events in the `ez_sync_events` table, in commit order, read with SQL: the sync
 * client keeps its outbox there. `executor` is the storage or one of its transactions.
 */
export async function pendingEvents(
  executor: DBExecutor,
  scope: { collection?: string; recordId?: string } = {},
): Promise<OutboxEvent[]> {
  const { rows } = await executor.exec({
    sql: 'SELECT id, type, collection, "recordId", data FROM ez_sync_events ORDER BY seq',
    params: [],
    method: "all",
    rowMode: "object",
  });
  return (rows as OutboxEvent[])
    .map((row) => ({
      ...row,
      // JSON text on SQLite, `jsonb` on Postgres.
      data: typeof row.data === "string" ? JSON.parse(row.data) : row.data,
    }))
    .filter(
      (event) =>
        (scope.collection === undefined || event.collection === scope.collection) &&
        (scope.recordId === undefined || event.recordId === scope.recordId),
    );
}

/** Every skipped remote event, read with SQL like {@link pendingEvents}. */
export async function skippedEvents(executor: DBExecutor): Promise<unknown[]> {
  const { rows } = await executor.exec({
    sql: 'SELECT collection, "recordId", event FROM ez_sync_skipped_remote_events',
    params: [],
    method: "all",
    rowMode: "object",
  });
  return (rows as { event: unknown }[]).map((row) => ({
    ...row,
    event: typeof row.event === "string" ? JSON.parse(row.event) : row.event,
  }));
}

/**
 * A storage whose next transaction fails once it has written `table`: the write happened,
 * and the rollback must undo it.
 */
export function failAfterWriting<S extends DBStorage>(dbStorage: S, table: string, error: Error) {
  const transaction = dbStorage.transaction.bind(dbStorage);
  let armed = true;
  dbStorage.transaction = (fn) =>
    transaction((tx) =>
      fn({
        async exec(query) {
          const result = await tx.exec(query);
          if (armed && /^(INSERT INTO|DELETE FROM) /.test(query.sql) && query.sql.includes(table)) {
            armed = false;
            throw error;
          }
          return result;
        },
      }),
    );
  return dbStorage;
}
