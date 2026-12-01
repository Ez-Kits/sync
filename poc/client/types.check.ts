/** Compile-time checks only (`npm run typecheck`): the API stays as type-safe as today. */
import { createSyncClient, defineCollection, type SyncClient } from "./ezsync.ts";

interface Todo {
  id: string;
  title: string;
  status: "open" | "done";
}
interface Tag {
  slug: number;
  label: string;
}

const todos = defineCollection<Todo>()({
  name: "todos",
  primaryKey: "id",
  columns: ["id", "title", "status"],
});
const tags = defineCollection<Tag>()({
  name: "tags",
  primaryKey: "slug",
  columns: ["slug", "label"],
});

// @ts-expect-error: "owner" is not a column of Todo
defineCollection<Todo>()({ name: "todos", primaryKey: "id", columns: ["id", "owner"] });

declare const client: SyncClient<{ todos: typeof todos; tags: typeof tags }>;

async function checks() {
  await client.collections.todos.insert({ id: "1", title: "t", status: "open" });
  // @ts-expect-error: status must be "open" | "done"
  await client.collections.todos.insert({ id: "1", title: "t", status: "later" });
  // @ts-expect-error: title is required on insert
  await client.collections.todos.insert({ id: "1", status: "open" });
  await client.collections.todos.update("1", { status: "done" });
  // @ts-expect-error: the key of tags is a number
  await client.collections.tags.update("a", { label: "x" });
  // @ts-expect-error: the primary key cannot be patched
  await client.collections.todos.update("1", { id: "2" });
  const rows: Todo[] = await client.collections.todos.all();
  const labels: string[] = (await client.collections.tags.all()).map((t) => t.label);
  // @ts-expect-error: unknown collection
  void client.collections.users;
  await client.transaction((tx) => {
    tx.todos.insert({ id: "2", title: "x", status: "open" });
    tx.tags.delete(3);
    // @ts-expect-error: wrong key type inside a transaction too
    tx.tags.delete("3");
  });
  return [rows, labels, createSyncClient];
}
void checks;
