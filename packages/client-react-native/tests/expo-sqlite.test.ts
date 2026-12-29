import type { Database } from "sql.js";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { expoSqliteAdapter } from "../src";
import { connectionTo, SQL } from "./expo-sqlite.ts";

let database: Database;
const exec = vi.fn<(sql: string) => void>();
const finalize = vi.fn<() => void>();

const adapter = () => {
  const connection = connectionTo(database);
  return expoSqliteAdapter({
    execAsync: (sql) => {
      exec(sql);
      return connection.execAsync(sql);
    },
    prepareAsync: async (sql) => {
      const statement = await connection.prepareAsync(sql);
      return {
        ...statement,
        finalizeAsync: () => {
          finalize();
          return statement.finalizeAsync();
        },
      };
    },
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  database = new SQL.Database();
  database.exec("CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER)");
});

test("runs a transaction, and commits it", async () => {
  const app = adapter();
  await app.transaction(async (transaction) => {
    await transaction.execute("INSERT INTO t VALUES (?1, ?2)", ["a", 1]);
    expect(await transaction.query("SELECT n, id FROM t WHERE id = ?1", ["a"])).toEqual([[1, "a"]]);
  });
  await app.transaction(async () => undefined);
  expect(database.exec("SELECT * FROM t")[0]!.values).toEqual([["a", 1]]);
  expect(finalize).toHaveBeenCalledTimes(2);
  const begin = ["BEGIN IMMEDIATE", "COMMIT"];
  const statements = ["PRAGMA busy_timeout = 5000", ...begin, ...begin];
  expect(exec.mock.calls.flat()).toEqual(statements);
});

test("rolls back, and throws the first error", async () => {
  const failing = adapter().transaction(async (transaction) => {
    await transaction.execute("INSERT INTO t VALUES (?1, ?2)", ["a", 1]);
    await transaction.execute("INSERT INTO t VALUES (?1, ?2)", ["a", 2]);
  });
  await expect(failing).rejects.toThrow("UNIQUE");
  expect(database.exec("SELECT * FROM t")).toEqual([]);
  expect(finalize).toHaveBeenCalledTimes(2);

  const rolledBack = adapter().transaction(async () => {
    database.exec("ROLLBACK");
    throw new Error("disk full");
  });
  await expect(rolledBack).rejects.toThrow("disk full");
});
