import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DBQuery } from "@ez-kits/sync-client-core";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { destroyBetterSqlite3Database, openBetterSqlite3Engine } from "../src";

const run = (sql: string, params: unknown[] = []): DBQuery => ({ sql, params, method: "run" });
const all = (sql: string, params: unknown[] = []): DBQuery => ({ sql, params, method: "all" });

let folder: string;
let filename: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ez-sync-"));
  filename = join(folder, "app.db");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("runs scripts, binds parameters and returns rows in both row modes", async () => {
  const engine = await openBetterSqlite3Engine();
  await engine.exec(
    run(
      "CREATE TABLE t (id TEXT PRIMARY KEY, done INTEGER, note TEXT); CREATE INDEX i ON t (done);",
    ),
  );
  expect(
    await engine.exec(run("INSERT INTO t VALUES (?, ?, ?), ('b', 0, 'x')", ["a", true, undefined])),
  ).toEqual({ rows: [], affectedRows: 2 });
  const select = "SELECT id, done, note FROM t ORDER BY id";
  expect((await engine.exec(all(select))).rows).toEqual([
    ["a", 1, null],
    ["b", 0, "x"],
  ]);
  expect((await engine.exec({ ...all(select), rowMode: "object" })).rows).toEqual([
    { id: "a", done: 1, note: null },
    { id: "b", done: 0, note: "x" },
  ]);
  expect((await engine.exec({ sql: select, params: [], method: "get" })).rows).toEqual([
    ["a", 1, null],
  ]);
  expect(
    (await engine.exec({ sql: "SELECT id FROM t WHERE id = ?", params: ["z"], method: "get" }))
      .rows,
  ).toEqual([]);
  await engine.close();
});

test("a joined row keeps columns that share a name", async () => {
  const engine = await openBetterSqlite3Engine();
  expect(
    (await engine.exec(all("SELECT * FROM (SELECT 1 AS id) a JOIN (SELECT 2 AS id) b"))).rows,
  ).toEqual([[1, 2]]);
  await engine.close();
});

test("any method runs any statement: writes with `all`, returned rows with `run`", async () => {
  const engine = await openBetterSqlite3Engine();
  await engine.exec(run("CREATE TABLE t (v TEXT)"));
  // The sync core sends its writes this way.
  expect(await engine.exec(all("INSERT INTO t VALUES (?1)", ["a"]))).toEqual({
    rows: [],
    affectedRows: 1,
  });
  expect(await engine.exec(run("INSERT INTO t VALUES (?) RETURNING v", ["b"]))).toEqual({
    rows: [],
  });
  const returning = "INSERT INTO t VALUES (?), (?) RETURNING v";
  expect((await engine.exec({ sql: returning, params: ["c", "d"], method: "get" })).rows).toEqual([
    ["c"],
  ]);
  expect((await engine.exec(all("SELECT v FROM t ORDER BY v"))).rows).toEqual([
    ["a"],
    ["b"],
    ["c"],
    ["d"],
  ]);
  await engine.close();
});

test("failed statements reject", async () => {
  const engine = await openBetterSqlite3Engine();
  await expect(engine.exec(run("SELECT * FROM missing"))).rejects.toThrow("no such table");
  await expect(engine.exec(all("SELECT * FROM missing"))).rejects.toThrow("no such table");
  await engine.close();
});

test("a file is durable and survives closing; destroying it removes every file", async () => {
  const first = await openBetterSqlite3Engine({ filename });
  expect(first.database.pragma("journal_mode", { simple: true })).toBe("wal");
  expect(first.database.pragma("synchronous", { simple: true })).toBe(2);
  await first.exec(run("CREATE TABLE t (v TEXT)"));
  await first.exec(run("INSERT INTO t VALUES (?)", ["kept"]));
  await first.close();

  const second = await openBetterSqlite3Engine({ filename });
  expect((await second.exec(all("SELECT v FROM t"))).rows).toEqual([["kept"]]);
  await second.close();

  // Left behind by a process that crashed.
  for (const suffix of ["-journal", "-wal", "-shm"]) writeFileSync(`${filename}${suffix}`, "");
  await destroyBetterSqlite3Database({ filename });
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    expect(existsSync(`${filename}${suffix}`)).toBe(false);
  }
  // Deleting again, or an in-memory database, does nothing.
  await destroyBetterSqlite3Database({ filename });
  await destroyBetterSqlite3Database({ filename: ":memory:" });
  await destroyBetterSqlite3Database();
});

test("a file that is not a database is refused and released", async () => {
  writeFileSync(filename, "not a database, but long enough to be read as one".repeat(100));
  await expect(openBetterSqlite3Engine({ filename })).rejects.toThrow("not a database");
  rmSync(filename);
});

test("database options reach better-sqlite3", async () => {
  await expect(
    openBetterSqlite3Engine({ filename, databaseOptions: { fileMustExist: true } }),
  ).rejects.toThrow("unable to open database file");
});
