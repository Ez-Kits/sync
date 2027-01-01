import { createSyncClient } from "@ez-kits/sync-client-core";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { defineDemo, pretend } from "ez-demo";
import { getFirestore } from "firebase/firestore";
import { showDevice } from "~/sides";
import { newTodo } from "~/todos";
import { openAdapter, todosCollection } from "./shared/src/setup";
import revisions from "./turn-it-on/src/example";

export default defineDemo({
  tabs: [
    {
      title: "Two devices",
      hint: "This Firestore takes only the next revision of a todo. The later write is rejected once, and then settled.",
      async run(stage) {
        const firestore = getFirestore({ name: crypto.randomUUID() });
        const uid = "ada";
        let rejected = 0;
        // The security rule in the guide.
        firestore.rules = ({ before, after }) => {
          const follows = after.rev === Number(before?.rev ?? 0) + 1;
          if (!follows) rejected++;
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
        }) ;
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
            const before = rejected;
            round++;
            for (const client of [laptop, phone]) client.stopSync();
            await laptop.collections.todos.update({ id: todo.id, title: `Find Vega ${round}` });
            await phone.collections.todos.update({ id: todo.id, completed: round % 2 === 1 });
            for (const client of [laptop, phone]) client.startSync();
            for (const client of [laptop, phone]) await client.waitForPushed({ timeoutMs: 10_000 });
            stage.say(rejected > before ? "Rejected once, then settled" : "No conflict");
          },
          row,
        );
      },
    },
  ],
});
