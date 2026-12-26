import { defineDemo, pretend } from "ez-demo";
import { lines, newTodo } from "~/todos";
import { todosCollection } from "./shared/src/setup";
import openApp from "./example-nodesqlite-in-nodejs/src/example";

export default defineDemo({
  tabs: [
    {
      title: "An app on node:sqlite",
      hint: "The guide's engine runs on a stand-in for node:sqlite. Add todos, then close the app and open it again.",
      async run(stage) {
        pretend({ todosCollection });
        const row = stage.row();
        const list = stage.list("app.db");
        const start = async () => {
          const { client } = await openApp();
          client.liveQuery({
            query: () => client.collections.todos.getMany(),
            onData: (rows) => list.show(lines(rows)),
          });
          return client;
        };
        let client: Awaited<ReturnType<typeof start>> | undefined = await start();
        const add = stage.button("Add a todo", () => client?.collections.todos.insert(newTodo()), row);
        const power = stage.button(
          "Close the app",
          async () => {
            power.disabled = true;
            if (client) {
              await client.dispose();
              client = undefined;
              list.show([]);
            } else client = await start();
            add.disabled = !client;
            power.textContent = client ? "Close the app" : "Open the app";
            power.disabled = false;
          },
          row,
        );
      },
    },
  ],
});
