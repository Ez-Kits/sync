/**
 * Two browser storage engines behind the core's storage interface: sql.js (SQLite) and
 * PGlite (Postgres). In the real package these come from today's `DBStorage` packages; the
 * PGlite one shows how a callback-style `transaction(fn)` (the `DBStorage` contract) is held
 * open while the core runs its statements.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import initSqlJs from "sql.js";
import { PGlite } from "@electric-sql/pglite";
import type { EngineStorage, QueryResult, StorageTransaction } from "./ezsync.ts";

const normalize = (v: unknown) => (typeof v === "bigint" ? Number(v) : v);

export async function sqlJsStorage(file: string, appSchema: string): Promise<EngineStorage> {
  const SQL = await initSqlJs();
  const db = existsSync(file) ? new SQL.Database(readFileSync(file)) : new SQL.Database();
  db.exec(appSchema);
  const persist = () => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, db.export());
  };
  const exec = async (sql: string, params: unknown[]): Promise<QueryResult> => {
    const statement = db.prepare(sql);
    try {
      statement.bind(params.map((p) => (typeof p === "boolean" ? Number(p) : p)) as never);
      const rows: unknown[][] = [];
      while (statement.step()) rows.push(statement.get());
      return { columns: statement.getColumnNames(), rows };
    } finally {
      statement.free();
    }
  };
  return {
    dialect: "sqlite",
    begin: async () => {
      db.run("BEGIN");
      return {
        exec,
        commit: async () => {
          db.run("COMMIT");
          persist(); // sql.js snapshots after every commit, as sync-client-storage-sqljs does
        },
        rollback: async () => void db.run("ROLLBACK"),
      };
    },
  };
}

export async function pgliteStorage(dataDir: string, appSchema: string): Promise<EngineStorage> {
  mkdirSync(dataDir, { recursive: true });
  const db = new PGlite(dataDir);
  await db.exec(appSchema);
  return {
    dialect: "postgres",
    // Turn `transaction(fn)` into begin / commit: fn stays pending until the core ends it.
    begin: () =>
      new Promise<StorageTransaction>((resolveBegin, rejectBegin) => {
        db.transaction(
          (tx) =>
            new Promise<void>((finish, abort) => {
              resolveBegin({
                exec: async (sql, params) => {
                  const r = await tx.query<unknown[]>(sql, params as unknown[], {
                    rowMode: "array",
                  });
                  return {
                    columns: r.fields.map((f) => f.name),
                    rows: r.rows.map((row) => row.map(normalize)),
                  };
                },
                commit: async () => finish(),
                rollback: async () => abort(new Error("rolled back")),
              });
            }),
        ).catch((e) => (String(e).includes("rolled back") ? undefined : rejectBegin(e)));
      }),
  };
}
