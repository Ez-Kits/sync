import { rm } from "node:fs/promises";
import type { DBEngine, DBQuery, DBQueryResult } from "@ez-kits/sync-client-core";
import BetterSqlite3, { type Database, type Options } from "better-sqlite3";
import { bindArguments } from "./bind";

export interface BetterSqlite3EngineOptions {
  /** The database file; its folder must exist. Omit for an in-memory database. */
  filename?: string;
  /** Passed to better-sqlite3, e.g. `timeout` or `nativeBinding`. */
  databaseOptions?: Options;
}

export interface BetterSqlite3Engine extends DBEngine {
  /** The underlying better-sqlite3 database, for pragmas, migrations or tooling. */
  readonly database: Database;
}

function execute(database: Database, query: DBQuery): DBQueryResult {
  // Without parameters every statement runs, so migrations can be one script.
  if (query.method === "run" && query.params.length === 0) {
    database.exec(query.sql);
    return { rows: [] };
  }
  const statement = database.prepare(query.sql);
  const params = bindArguments(query.sql, query.params);
  // better-sqlite3 reads rows only from statements that return them, and runs only the others.
  if (!statement.reader) {
    return { rows: [], affectedRows: statement.run(...params).changes };
  }
  statement.raw(query.rowMode !== "object");
  const rows = statement.all(...params);
  if (query.method === "run") return { rows: [] };
  return { rows: query.method === "get" ? rows.slice(0, 1) : rows };
}

/**
 * Open a SQLite file with better-sqlite3, in this process. A file is opened in WAL mode with
 * `synchronous = FULL`, so a committed write survives a power loss.
 */
export async function openBetterSqlite3Engine(
  options: BetterSqlite3EngineOptions = {},
): Promise<BetterSqlite3Engine> {
  const database = new BetterSqlite3(options.filename ?? ":memory:", options.databaseOptions);
  try {
    database.pragma("journal_mode = WAL");
    database.pragma("synchronous = FULL");
  } catch (error) {
    // For example a file that is not a database, which SQLite only finds out here.
    database.close();
    throw error;
  }
  return {
    database,
    exec: async (query) => execute(database, query),
    close: async () => void database.close(),
  };
}

/**
 * Delete the database `openBetterSqlite3Engine` opens with these options: its file and the
 * journal files next to it. Does nothing for an in-memory or missing database.
 */
export async function destroyBetterSqlite3Database(
  options: BetterSqlite3EngineOptions = {},
): Promise<void> {
  const { filename } = options;
  if (!filename || filename === ":memory:") return;
  // The file goes last: after a failed delete, trying again still finds the whole database.
  for (const suffix of ["-journal", "-shm", "-wal", ""]) {
    await rm(`${filename}${suffix}`, { force: true });
  }
}
