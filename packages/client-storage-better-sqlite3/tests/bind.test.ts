import BetterSqlite3 from "better-sqlite3";
import { expect, test } from "vite-plus/test";
import { bindArguments } from "../src/bind";

const select = (sql: string, params: unknown[]) => {
  const database = new BetterSqlite3(":memory:");
  try {
    return database
      .prepare(sql)
      .raw()
      .get(...bindArguments(sql, params));
  } finally {
    database.close();
  }
};

test("binds plain and numbered parameters by position", () => {
  expect(select("SELECT ?, ?", ["a", "b"])).toEqual(["a", "b"]);
  expect(select("SELECT ?2, ?1, ?2", ["a", "b"])).toEqual(["b", "a", "b"]);
  // SQLite gives a plain `?` the number after the largest one so far.
  expect(select("SELECT ?2, ?, ?1", ["a", "b", "c"])).toEqual(["b", "c", "a"]);
});

test("ignores question marks that are not parameters", () => {
  expect(
    select("SELECT '?1''?2', \"a?3\", `a?3`, [a?3], ? /* ?4 */ FROM (SELECT 1 AS \"a?3\") -- ?5", [
      "x",
    ]),
  ).toEqual(["?1'?2", 1, 1, 1, "x"]);
  expect(select("SELECT ? /* ?2", ["x"])).toEqual(["x"]);
});

test("converts undefined and booleans, and keeps bigints and bytes exact", () => {
  expect(
    select("SELECT ?, ?, ?, CAST(? AS TEXT), hex(?)", [
      undefined,
      true,
      false,
      9007199254740993n,
      new Uint8Array([1, 255]),
    ]),
  ).toEqual([null, 1, 0, "9007199254740993", "01FF"]);
});

test("a missing or extra value is refused, not bound as NULL", () => {
  expect(() => select("SELECT ?, ?", ["a"])).toThrow("Too few parameter values");
  expect(() => select("SELECT ?1, ?2", ["a"])).toThrow('Missing named parameter "2"');
  expect(() => select("SELECT ?", ["a", "b"])).toThrow("Too many parameter values");
  expect(() => select("SELECT ?1", ["a", "b"])).toThrow("Too many parameter values");
});
