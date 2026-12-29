import type { DatabaseAdapter, SqlValue } from "./types.ts";

/** What the adapter uses of expo-sqlite's `SQLiteDatabase`. */
export interface ExpoSqliteConnection {
  execAsync(sql: string): Promise<void>;
  prepareAsync(sql: string): Promise<{
    executeForRawResultAsync(args: SqlValue[]): Promise<{ getAllAsync(): Promise<unknown[]> }>;
    finalizeAsync(): Promise<void>;
  }>;
}

/**
 * Keeps the client's data in a database that the app opened with expo-sqlite.
 *
 * Give it a connection of its own, so that the app's statements do not end up in its
 * transactions: `openDatabaseSync("app.db", { useNewConnection: true })`.
 */
export function expoSqliteAdapter(connection: ExpoSqliteConnection): DatabaseAdapter {
  // Waits while the app writes, instead of failing.
  let ready: Promise<void> | undefined;
  const query = async (sql: string, args: SqlValue[]) => {
    const statement = await connection.prepareAsync(sql);
    try {
      const result = await statement.executeForRawResultAsync(args);
      return (await result.getAllAsync()) as SqlValue[][];
    } finally {
      await statement.finalizeAsync();
    }
  };
  return {
    transaction: async (work) => {
      await (ready ??= connection.execAsync("PRAGMA busy_timeout = 5000"));
      await connection.execAsync("BEGIN IMMEDIATE");
      try {
        await work({ query, execute: async (sql, args) => void (await query(sql, args)) });
        await connection.execAsync("COMMIT");
      } catch (error) {
        // SQLite may have rolled back already. The first error says more.
        await connection.execAsync("ROLLBACK").catch(() => undefined);
        throw error;
      }
    },
  };
}
