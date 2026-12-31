import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDemo, pretend, type Stage } from "ez-demo";
import type { startServer } from "~/rest-server";
import { showSides } from "~/sides";
import { newTodo, type Todo } from "~/todos";
import lastWriteWins from "./last-write-wins-recommended-for-most-apps/src/example";
import merge from "./merge-fields/src/example";
import { withServer } from "./shared/src/rest";
import { todosCollection } from "./shared/src/setup";
import ownResolver from "./writing-your-own-resolver/src/example";

const openClient = (parts: ReturnType<typeof withServer>["parts"], extra: object = {}) =>
  createSyncClient({ ...parts, ...extra });
type Client = ReturnType<typeof openClient>;
type Edit = Partial<Todo>;

/** Both devices edit the same todo while they are apart, then meet again. */
async function play(
  stage: Stage,
  client: Client,
  server: ReturnType<typeof startServer>,
  choices: { label: string; here: Edit; there: Edit; last?: "here" }[],
) {
  const row = stage.row();
  showSides(stage, client, server, "The other device");
  const todo = newTodo("Find Orion");
  server.write({ ...todo, updatedAt: 1 });
  client.startSync();
  let time = Date.now();
  for (const { label, here, there, last } of choices)
    stage.button(
      label,
      async () => {
        client.stopSync();
        time += 1000;
        const mine = last === "here" ? time + 10 : time;
        await client.collections.todos.update({ id: todo.id, completed: false, ...here, updatedAt: mine });
        server.write({ id: todo.id, completed: false, ...there, updatedAt: time + 5 });
        // The connection comes back, but drops the first push. So the other
        // device's edit arrives while this one's is still waiting.
        server.failures = 1;
        client.startSync();
      },
      row,
    );
}

export default defineDemo({
  tabs: [
    {
      title: "Last write wins",
      hint: "Both devices rename the todo while they are apart. Choose who does it last.",
      async run(stage) {
        const { server, parts } = withServer();
        pretend({ createSyncClient, todosCollection, ...parts });
        const { client } = await lastWriteWins();
        await play(stage, client, server, [
          { label: "This device is last", last: "here", here: { title: "Find Vega" }, there: { title: "Find Lyra" } },
          { label: "The other device is last", here: { title: "Find Vega" }, there: { title: "Find Lyra" } },
        ]);
      },
    },
    {
      title: "Merge fields",
      hint: "One device writes a longer title, and the other finishes the todo. The merge keeps both.",
      async run(stage) {
        const { server, parts } = withServer();
        await play(stage, openClient(parts, merge), server, [
          {
            label: "Edit on both",
            here: { title: "Find Orion and its nebula" },
            there: { title: "Find Orion", completed: true },
          },
        ]);
      },
    },
    {
      title: "Your own resolver",
      hint: "The guide's resolver never reopens a todo that is finished here. Otherwise the other device wins.",
      async run(stage) {
        const { server, parts } = withServer();
        await play(stage, openClient(parts, ownResolver), server, [
          { label: "Finish it here, rename it there", here: { completed: true }, there: { title: "Find Lyra" } },
          { label: "Rename it on both", here: { title: "Find Vega" }, there: { title: "Find Lyra" } },
        ]);
      },
    },
  ],
});
