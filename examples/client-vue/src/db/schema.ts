import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** The app's table. EzSync syncs it as the `todos` collection. */
export const todos = sqliteTable("todos", {
  // String ids: records are created on many devices, so auto-increment numbers would collide.
  id: text().primaryKey(),
  title: text().notNull(),
  completed: integer({ mode: "boolean" }).notNull().default(false),
  updatedAt: integer().notNull(),
});

export type Todo = typeof todos.$inferSelect;
