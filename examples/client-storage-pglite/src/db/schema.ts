import { bigint, boolean, pgTable, text } from "drizzle-orm/pg-core";

/** The app's table, as a Postgres table. EzSync syncs it as the `todos` collection. */
export const todos = pgTable("todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  completed: boolean().notNull().default(false),
  updatedAt: bigint({ mode: "number" }).notNull(),
});

export type Todo = typeof todos.$inferSelect;
