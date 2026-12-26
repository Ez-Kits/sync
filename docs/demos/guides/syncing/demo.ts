import { createSyncClient, PendingWritesError } from "@ez-kits/sync-client-core";
import { defineDemo, make, pretend } from "ez-demo";
import { showDevice, showSides } from "~/sides";
import { newTodo } from "~/todos";
import destroy from "./deleting-the-local-database/src/example";
import showFirst from "./dont-gate-the-screen-on-caughtup/src/example";
import showPullState from "./first-sync-and-pull-state/src/example";
import showRole from "./many-tabs/src/example";
import showPending from "./pending-writes/src/example";
import { withServer } from "./shared/src/rest";
import { todosCollection } from "./shared/src/setup";
import startAndStop from "./start-and-stop/src/example";
import showStatus from "./sync-status/src/example";
import waitUntilPushed from "./wait-until-everything-is-pushed/src/example";

/** The guide's own first lines create the client, start it and stop it. */
async function openClient() {
  const { server, parts } = withServer();
  pretend({ createSyncClient, todosCollection, ...parts });
  const { client } = await startAndStop();
  pretend({ client });
  return { client, server };
}

export default defineDemo({
  tabs: [
    {
      title: "Start and stop",
      hint: "Add todos while sync is stopped, then start it. They wait, and then they go.",
      async run(stage) {
        const { client, server } = await openClient();
        const row = stage.row();
        stage.button("Start sync", () => client.startSync(), row);
        stage.button("Stop sync", () => client.stopSync(), row);
        stage.button("Add here", () => client.collections.todos.insert(newTodo()), row);
        stage.button("Add on the server", () => server.write(newTodo()), row);
        const state = stage.row();
        const badge = stage.add(make("span", "badge"), state);
        const line = stage.add(make("span", "badge"), state);
        const warning = stage.add(make("span"), state);
        showSides(stage, client, server);
        pretend({ badge, line, warning });
        await showStatus();
        await showPending();
      },
    },
    {
      title: "First sync",
      hint: "The server already has three todos. The app moves on as soon as there is something to show.",
      async run(stage) {
        const { client, server } = await openClient();
        for (let count = 0; count < 3; count++) server.write(newTodo());
        pretend({ router: { go: (path: string) => stage.say(`Opened ${path}`) } });
        const button = stage.button("Sync for the first time", async () => {
          button.disabled = true;
          await showPullState();
          await showFirst();
        });
        showSides(stage, client, server);
      },
    },
    {
      title: "Wait for a push",
      hint: "Adds five todos, and says when the server has all of them.",
      async run(stage) {
        const { client, server } = await openClient();
        client.startSync();
        await showRole();
        stage.button("Add five and wait", async () => {
          stage.say("Waiting…");
          await client.collections.todos.insertMany([1, 2, 3, 4, 5].map(() => newTodo()));
          await waitUntilPushed();
          stage.say("All pushed");
        });
        showSides(stage, client, server);
      },
    },
    {
      title: "Delete the database",
      hint: "Add a todo that nobody has synced. The guide's code finds it, and then deletes everything.",
      async run(stage) {
        const { client } = await openClient();
        pretend({ PendingWritesError });
        const row = stage.row();
        stage.button("Add here", () => client.collections.todos.insert(newTodo()), row);
        const list = showDevice(stage, client);
        const button = stage.button(
          "Delete it",
          async () => {
            button.disabled = true;
            await destroy();
            list.show([]);
            stage.say("Database deleted");
          },
          row,
        );
      },
    },
  ],
});
