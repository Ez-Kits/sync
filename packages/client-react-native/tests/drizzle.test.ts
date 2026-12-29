import { count, defineRelations, eq, sql } from "drizzle-orm";
import { blob, index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import initSqlJs, { type SqlValue } from "sql.js";
import { expect, test } from "vite-plus/test";
import type { SyncClient } from "../src";
import { createDrizzle, drizzleCollection } from "../src/drizzle.ts";

const todos = sqliteTable("my_todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  done: integer({ mode: "boolean" }).notNull(),
  tags: text({ mode: "json" }).$type<string[]>(),
  hours: real(),
});
const members = sqliteTable("members", { list: text(), user: integer(), role: text() }, (table) => [
  index("roles").on(table.role),
  primaryKey({ columns: [table.list, table.user] }),
]);

test("a collection has the table's key and types", () => {
  expect(drizzleCollection("todos", todos)).toEqual({
    name: "todos",
    key: ["id"],
    table: { name: "my_todos", booleans: ["done"], json: ["tags"] },
  });
  expect(drizzleCollection("members", members)).toMatchObject({ key: ["list", "user"] });
});

test("refuses tables that rows cannot sync with", () => {
  const id = text().primaryKey();
  const renamed = sqliteTable("t", { id, listId: text("list_id") });
  expect(() => drizzleCollection("t", renamed)).toThrow('"list_id" of "t" must have the name');
  const dated = sqliteTable("t", { id, at: integer({ mode: "timestamp" }) });
  expect(() => drizzleCollection("t", dated)).toThrow('"at" of "t" has values that JSON');
  const binary = sqliteTable("t", { id, file: blob() });
  expect(() => drizzleCollection("t", binary)).toThrow('"file" of "t"');
  expect(() => drizzleCollection("t", sqliteTable("t", { id: text() }))).toThrow("primary key");
});

test("reads the client's database", async () => {
  const database = new (await initSqlJs()).Database();
  database.exec(`
    CREATE TABLE my_todos (id TEXT PRIMARY KEY, title TEXT, done INTEGER, tags TEXT, hours REAL);
    INSERT INTO my_todos VALUES ('a', 'one', 1, '["x"]', 1.5), ('b', 'two', 0, NULL, NULL);
  `);
  const read = (statement: string, args: unknown[], isObject: boolean) => {
    const prepared = database.prepare(statement, args as SqlValue[]);
    const rows: unknown[] = [];
    while (prepared.step()) rows.push(isObject ? prepared.getAsObject() : prepared.get());
    prepared.free();
    return rows;
  };
  const client = {
    query: async (statement: string, args: unknown[]) => read(statement, args, true),
    queryRows: async (statement: string, args: unknown[]) => read(statement, args, false),
  } as unknown as SyncClient;
  const one = { id: "a", title: "one", done: true, tags: ["x"], hours: 1.5 };

  const db = createDrizzle(client);
  expect(await db.select().from(todos).where(eq(todos.done, true))).toEqual([one]);
  expect(await db.select({ total: count() }).from(todos)).toEqual([{ total: 2 }]);
  expect(await db.select().from(todos).where(eq(todos.id, "a")).get()).toEqual(one);
  expect(await db.all(sql`SELECT id FROM my_todos ORDER BY id`)).toEqual([
    { id: "a" },
    { id: "b" },
  ]);
  await db.run(sql`SELECT 1`);

  const related = createDrizzle(client, { relations: defineRelations({ todos }) });
  expect(await related.query.todos.findFirst({ where: { id: "a" } })).toEqual(one);
});
