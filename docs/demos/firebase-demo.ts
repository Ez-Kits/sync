/** The same demo for both Firebase databases: this device beside the console. */
import type { Stage } from "ez-demo";
import { showDevice } from "~/sides";
import { newTodo, type Todo } from "~/todos";

interface Client {
  collections: {
    todos: {
      getMany(): Promise<Todo[]>;
      insert(todo: Todo): Promise<void>;
      update(todo: Partial<Todo>): Promise<void>;
      delete(id: string): Promise<void>;
    };
  };
  liveQuery(options: object): unknown;
  startSync(): void;
  stopSync(): void;
}
interface Remote {
  /** Everything in the database, deleted todos included. */
  docs(): (Partial<Todo> & { deleted?: boolean })[];
  add(todo: Todo): void;
  listen(listener: () => void): void;
}

export function firebaseDemo(stage: Stage, client: Client, remote: Remote, name: string) {
  const { todos } = client.collections;
  const row = stage.row();
  stage.button("Add here", () => todos.insert(newTodo()), row);
  stage.button(`Add in ${name}`, () => remote.add(newTodo()), row);
  const first = async (act: (todo: Todo) => Promise<void>) => {
    const [todo] = (await todos.getMany()).filter((item) => !item.completed);
    if (todo) await act(todo);
  };
  stage.button("Finish one", () => first(({ id }) => todos.update({ id, completed: true, updatedAt: Date.now() })), row);
  stage.button("Delete one", () => first(({ id }) => todos.delete(id)), row);
  showDevice(stage, client);
  const list = stage.list(name);
  remote.listen(() =>
    list.show(
      remote.docs().map(({ title, completed, deleted }) => `${title}${deleted ? ", deleted" : completed ? " (done)" : ""}`),
    ),
  );
  client.startSync();
  stage.onStop(() => client.stopSync());
}
