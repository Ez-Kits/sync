import {
  type AnyRelations,
  type EmptyRelations,
  getColumns,
  type InferSelectModel,
} from "drizzle-orm";
// Deep import: the driver entry point would pull in sql.js.
import { sqlJsCodecs } from "drizzle-orm/sql-js/codecs";
import {
  type DrizzleSQLiteConfig,
  getTableConfig,
  type SQLiteTable,
} from "drizzle-orm/sqlite-core";
import { drizzle, type SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import type { SyncClient } from "./client.ts";
import { syncCollection } from "./collection.ts";
import type { SyncCollection } from "./types.ts";

/** Columns whose value in the app is also the one that syncs as JSON. */
const SYNCED_COLUMNS = new Set([
  "SQLiteBoolean",
  "SQLiteInteger",
  "SQLiteNumeric",
  "SQLiteNumericNumber",
  "SQLiteReal",
  "SQLiteText",
  "SQLiteTextJson",
]);

/**
 * A synced collection whose rows are kept in a Drizzle table. Create the table with `migrations`,
 * such as the SQL that drizzle-kit generates.
 *
 * ```ts
 * const todos = sqliteTable("todos", { id: text().primaryKey(), title: text().notNull() });
 * const todosCollection = drizzleCollection("todos", todos);
 * ```
 */
export function drizzleCollection<Table extends SQLiteTable>(
  name: string,
  table: Table,
): SyncCollection<InferSelectModel<Table>> {
  const columns = Object.entries(getColumns(table));
  for (const [field, column] of columns) {
    if (column.name !== field) {
      throw new Error(
        `ez_sync: the column "${column.name}" of "${name}" must have the name of its field, "${field}"`,
      );
    }
    if (!SYNCED_COLUMNS.has(column.columnType)) {
      throw new Error(
        `ez_sync: "${field}" of "${name}" has values that JSON does not have. Rows sync as JSON: ` +
          "use a text, integer, real, boolean or JSON text column, such as an integer for a date",
      );
    }
  }
  const { name: tableName, primaryKeys } = getTableConfig(table);
  const composite = primaryKeys[0]?.columns.map((column) => column.name);
  const key = composite ?? columns.filter(([, { primary }]) => primary).map(([field]) => field);
  if (key.length === 0) throw new Error(`ez_sync: the table of "${name}" needs a primary key`);
  const ofType = (type: string) =>
    columns.filter(([, { columnType }]) => columnType === type).map(([field]) => field);
  return syncCollection<InferSelectModel<Table>>(name, {
    key: key as [never],
    table: { name: tableName, booleans: ofType("SQLiteBoolean"), json: ofType("SQLiteTextJson") },
  });
}

/**
 * Drizzle on the client's own database, to read the tables of its collections. Pass `relations`
 * for `db.query`. It cannot write: writes go through the client, so that they sync.
 *
 * ```ts
 * const db = createDrizzle(client);
 * const open = await db.select().from(todos).where(eq(todos.done, false));
 * ```
 */
export function createDrizzle<Relations extends AnyRelations = EmptyRelations>(
  client: SyncClient,
  config: DrizzleSQLiteConfig<Relations> = {},
): SqliteRemoteDatabase<unknown, Relations> {
  const all = async (sql: string, args: unknown[], rowMode?: "array" | "object") =>
    rowMode === "object"
      ? client.query<Record<string, any>>(sql, args)
      : ((await client.queryRows(sql, args)) as any[][]);
  return drizzle<Relations>(
    {
      all: all as never,
      get: (async (sql: string, args: unknown[], rowMode?: "array" | "object") =>
        (await all(sql, args, rowMode))[0]) as never,
      run: async (sql, args) => void (await client.queryRows(sql, args)),
    },
    { codecs: sqlJsCodecs, ...config },
  );
}
