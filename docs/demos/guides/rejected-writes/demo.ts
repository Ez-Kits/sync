import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDemo, pretend, type Stage } from "ez-demo";
import { signInAs } from "firebase/auth";
import type { startServer } from "~/rest-server";
import { showSides } from "~/sides";
import { newTodo } from "~/todos";
import retryAfterSignIn from "./common-case-the-user-was-signed-out/src/example";
import getNotified from "./get-notified/src/example";
import { withServer } from "./shared/src/rest";
import { todosCollection } from "./shared/src/setup";
import discard from "./writes-that-can-never-succeed/src/example";

const openClient = (parts: ReturnType<typeof withServer>["parts"], extra: object = {}) =>
  createSyncClient({ ...parts, ...extra });
type Client = ReturnType<typeof openClient>;

function show(stage: Stage, client: Client, server: ReturnType<typeof startServer>) {
  showSides(stage, client, server);
  const waiting = stage.list("Outbox", "Empty");
  client.subscribePendingWrites(({ total, rejected }) =>
    waiting.show(total ? [`${total} waiting`, `${rejected} rejected`] : []),
  );
  client.startSync();
}
function spamButtons(stage: Stage, client: Client) {
  const row = stage.row();
  stage.button("Add Spam", () => client.collections.todos.insert(newTodo("Spam")), row);
  stage.button("Add a todo", () => client.collections.todos.insert(newTodo()), row);
}
const isSpam = (event: { data?: { title?: unknown } }) => event.data?.title === "Spam";

export default defineDemo({
  tabs: [
    {
      title: "Get notified",
      hint: "This server rejects anything called Spam. Other todos still go through.",
      async run(stage) {
        const { server, parts } = withServer();
        server.rejects = isSpam;
        pretend({ createSyncClient, todosCollection, ...parts, showToast: (text: string) => stage.say(text) });
        const { client } = await getNotified();
        spamButtons(stage, client);
        show(stage, client, server);
      },
    },
    {
      title: "Signed out",
      hint: "Add a todo while signed out. The server rejects it, and takes it once you sign in.",
      async run(stage) {
        const { server, parts } = withServer();
        let signedIn = false;
        server.rejects = () => !signedIn;
        const client = openClient(parts);
        pretend({ client });
        signInAs(null);
        await retryAfterSignIn();
        const row = stage.row();
        stage.button("Add a todo", () => client.collections.todos.insert(newTodo()), row);
        const button = stage.button(
          "Sign in",
          () => {
            signedIn = !signedIn;
            button.textContent = signedIn ? "Sign out" : "Sign in";
            signInAs(signedIn ? "ada" : null);
          },
          row,
        );
        show(stage, client, server);
      },
    },
    {
      title: "Discard",
      hint: "Here the app gives up on a rejected write. The todo stays on this device only.",
      async run(stage) {
        const { server, parts } = withServer();
        server.rejects = isSpam;
        pretend({ isForever: () => true });
        const client = openClient(parts, discard);
        spamButtons(stage, client);
        show(stage, client, server);
      },
    },
  ],
});
