import { defineDemo, pretend } from "ez-demo";
import { newTodo } from "~/todos";
import { openStorage } from "./shared/src/setup";
import useIt from "./use-it/src/example";

export default defineDemo({
  tabs: [
    {
      title: "Plain SQL",
      hint: "Every write and every query goes through the adapter from this page. It lists the open todos, newest first.",
      async run(stage) {
        const row = stage.row();
        const open = stage.list("Open todos");
        const stored = stage.list("The table itself");
        const dbStorage = openStorage();
        pretend({
          dbStorage,
          syncAdapter: undefined,
          render: async (rows: { title: string }[]) => {
            open.show(rows.map(({ title }) => title));
            const all = await dbStorage.exec({ sql: "SELECT title, completed FROM todos", params: [], method: "all" });
            stored.show(all.rows.map((values) => (values as unknown[]).join(", ")));
          },
        });
        const { client } = await useIt();
        const { todos } = client.collections;
        stage.button("Add a todo", () => todos.insert({ ...newTodo(), completed: 0 }), row);
        stage.button(
          "Finish one",
          async () => {
            const todo = (await todos.getMany()).find(({ completed }) => !completed);
            if (todo) await todos.update({ id: todo.id, completed: 1 });
          },
          row,
        );
        stage.button(
          "Insert, then fail",
          async () => {
            await client
              .transaction(async (tx) => {
                await tx.collections.todos.insert({ ...newTodo("Never saved"), completed: 0 });
                throw new Error("Stop here");
              })
              .catch((error: Error) => stage.say(`Rolled back: ${error.message}`));
          },
          row,
        );
      },
    },
  ],
});
