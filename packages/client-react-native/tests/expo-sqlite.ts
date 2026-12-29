/** Stands in for expo-sqlite, with SQLite in WebAssembly. */
import initSqlJs, { type Database, type SqlValue } from "sql.js";
import type { ExpoSqliteConnection } from "../src";

export const SQL = await initSqlJs();

export function connectionTo(database: Database): ExpoSqliteConnection {
  return {
    execAsync: async (sql) => void database.exec(sql),
    prepareAsync: async (sql) => {
      const statement = database.prepare(sql);
      return {
        executeForRawResultAsync: async (args) => {
          statement.bind(args as SqlValue[]);
          return {
            getAllAsync: async () => {
              const rows: unknown[] = [];
              while (statement.step()) rows.push(statement.get());
              return rows;
            },
          };
        },
        finalizeAsync: async () => void statement.free(),
      };
    },
  };
}

export const connect = async () => connectionTo(new SQL.Database());
