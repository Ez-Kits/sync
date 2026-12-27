/** Tables that the guide mentions in passing. */
import type { DBExecutor } from "@ez-kits/sync-client-core";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { migrate } from "./shared/src/db/migrations";

export const settings = sqliteTable("settings", {
  id: text().primaryKey(),
  weeklyGoal: integer().notNull(),
  updatedAt: integer().notNull(),
});
export const sets = sqliteTable("sets", {
  id: text().primaryKey(),
  reps: integer().notNull(),
  updatedAt: integer().notNull(),
});
export const sessions = sqliteTable("sessions", {
  id: text().primaryKey(),
  status: text().notNull(),
  updatedAt: integer().notNull(),
});
export const milestones = sqliteTable("milestones", {
  id: text().primaryKey(),
  kind: text().notNull(),
});

export async function tables(db: DBExecutor) {
  await migrate(db);
  for (const sql of [
    "CREATE TABLE list_items (listId TEXT, position INTEGER, label TEXT, PRIMARY KEY (listId, position))",
    "CREATE TABLE settings (id TEXT PRIMARY KEY, weeklyGoal INTEGER, updatedAt INTEGER)",
    "CREATE TABLE sets (id TEXT PRIMARY KEY, reps INTEGER, updatedAt INTEGER)",
    "CREATE TABLE sessions (id TEXT PRIMARY KEY, status TEXT, updatedAt INTEGER)",
    "CREATE TABLE milestones (id TEXT PRIMARY KEY, kind TEXT)",
  ])
    await db.exec({ sql, params: [], method: "run" });
}
