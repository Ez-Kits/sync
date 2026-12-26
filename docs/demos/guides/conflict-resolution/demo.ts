import { createSyncClient } from "@ez-kits/sync-client-core";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { defineDemo, pretend, type Stage } from "ez-demo";
import { getFirestore } from "firebase/firestore";
import type { startServer } from "~/rest-server";
import { showDevice, showSides } from "~/sides";
import { newTodo, type Todo } from "~/todos";
import revisions from "./exact-conflicts-with-revisions/src/example";
import lastWriteWins from "./last-write-wins-recommended-for-most-apps/src/example";
import merge from "./merge-fields/src/example";
import { withServer } from "./shared/src/rest";
import { openAdapter, todosCollection } from "./shared/src/setup";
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
    {
      title: "Revisions",
      hint: "This Firestore takes only the next revision of a todo. The later write is refused once, and then settled.",
      async run(stage) {
        const firestore = getFirestore({ name: crypto.randomUUID() });
        const uid = "ada";
        let refused = 0;
        // The security rule in the guide.
        firestore.rules = ({ before, after }) => {
          const follows = after.rev === Number(before?.rev ?? 0) + 1;
          if (!follows) refused++;
          return follows;
        };
        pretend({ defineFirestoreCollectionSyncAdapterConfig, todosCollection, uid });
        const { result: config } = await revisions();
        const row = stage.row();
        const [laptop, phone] = ["Laptop", "Phone"].map((title) => {
          const client = createSyncClient({
            collections: [todosCollection],
            dbAdapter: openAdapter(),
            syncAdapter: createFirestoreSyncAdapter({
              db: firestore as never,
              collections: [
                {
                  ...config,
                  resolveRemoteId: (event) => String(event.type === "delete" ? event.id : event.data.id),
                  createCheckpoint: () => null,
                },
              ],
            }),
          });
          showDevice(stage, client, title);
          client.startSync();
          return client;
        }) as [Client, Client];
        const server = stage.list("Firestore");
        firestore.listeners.add(() =>
          server.show(
            firestore.docs(`users/${uid}/todos`).map((todo) => {
              const { title, rev } = todo as { title?: string; rev?: number };
              return `${title}, revision ${rev}`;
            }),
          ),
        );
        const todo = newTodo("Find Orion");
        await laptop.collections.todos.insert(todo);
        let round = 0;
        stage.button(
          "Edit on both",
          async () => {
            const before = refused;
            round++;
            for (const client of [laptop, phone]) client.stopSync();
            await laptop.collections.todos.update({ id: todo.id, title: `Find Vega ${round}` });
            await phone.collections.todos.update({ id: todo.id, completed: round % 2 === 1 });
            for (const client of [laptop, phone]) client.startSync();
            for (const client of [laptop, phone]) await client.waitForPushed({ timeoutMs: 10_000 });
            stage.say(refused > before ? "Refused once, then settled" : "No conflict");
          },
          row,
        );
      },
    },
  ],
});
