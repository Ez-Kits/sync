import { bigint, boolean, pgTable, text } from "drizzle-orm/pg-core";

export const todos = pgTable("todos", {
  id: text().primaryKey(),
  title: text().notNull(),
  completed: boolean().notNull().default(false),
  updatedAt: bigint({ mode: "number" }).notNull(),
});
