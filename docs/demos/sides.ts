import type { Stage } from "ez-demo";
import type { startServer } from "~/rest-server";
import { lines, type Todo } from "~/todos";

interface Client {
  collections: { todos: { getMany(): Promise<Todo[]> } };
  // biome-ignore lint/suspicious/noExplicitAny: every client has its own types.
  liveQuery(options: any): unknown;
}

/** Shows the todos of one device, and keeps them up to date. */
export function showDevice(stage: Stage, client: Client, title = "This device") {
  const list = stage.list(title);
  client.liveQuery({
    query: () => client.collections.todos.getMany(),
    onData: (rows: Todo[]) => list.show(lines(rows)),
  });
  return list;
}

export function showSides(stage: Stage, client: Client, server: ReturnType<typeof startServer>, other = "Server") {
  showDevice(stage, client);
  const there = stage.list(other);
  server.onChange(() => there.show(lines(server.rows())));
}
