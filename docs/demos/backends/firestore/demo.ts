import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { defineDemo, pretend } from "ez-demo";
import { type Firestore, getFirestore, limit, orderBy, serverTimestamp } from "firebase/firestore";
import { firebaseDemo } from "~/firebase-demo";
import { newTodo, type Todo } from "~/todos";
import onlyWhatChanged from "./pull-only-what-changed/src/example";
import { openAdapter, todos, todosCollection } from "./shared/src/setup";
import showRowsFirst from "./show-rows-on-the-first-sync/src/example";
import smallest from "./the-smallest-setup/src/example";

const consoleOf = (firestore: Firestore) => ({
  docs: () => firestore.docs("todos"),
  add: (todo: Todo) => firestore.put("todos", todo.id, { ...todo, updatedAt: serverTimestamp(), deleted: false }),
  listen: (listener: () => void) => void firestore.listeners.add(listener),
});
const globals = () => ({
  createSyncClient,
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
  defineDrizzleCollection,
  firebaseConfig: {},
  todos,
  todosCollection,
  dbAdapter: openAdapter(),
  orderBy,
  limit,
});

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "Smallest setup",
      hint: "The adapter from npm, with a Firestore that lives in this page. A deleted todo stays there as a tombstone.",
      async run(stage) {
        pretend(globals());
        const { client, firestore } = await smallest();
        const remote = consoleOf(firestore);
        firebaseDemo(
          stage,
          client,
          { ...remote, add: (todo) => firestore.put("todos", todo.id, { ...todo }) },
          "Firestore",
        );
      },
    },
    {
      title: "Only what changed",
      hint: "This setup reads only what is newer than its checkpoint. The server sets the time of every change.",
      async run(stage) {
        const firestore = getFirestore();
        pretend({ ...globals(), firestore });
        const { client } = await onlyWhatChanged();
        firebaseDemo(stage, client, consoleOf(firestore), "Firestore");
      },
    },
    {
      title: "Rows first",
      hint: "Firestore already has 60 todos. The first 50 show before the rest arrive.",
      async run(stage) {
        const firestore = getFirestore();
        firestore.delay = 400;
        for (let count = 1; count <= 60; count++)
          firestore.put("todos", `todo-${count}`, { ...newTodo(`Star ${count}`), id: `todo-${count}`, updatedAt: count });
        pretend({
          ...globals(),
          // The guide's code leaves out what the setups above already show.
          defineFirestoreCollectionSyncAdapterConfig: (options: object) =>
            defineFirestoreCollectionSyncAdapterConfig({
              collectionConfig: todosCollection,
              collectionPath: "todos",
              resolveRemoteId: (event) => String(event.type === "delete" ? event.id : event.data.id),
              createCheckpoint: () => null,
              ...options,
            }),
        });
        const { result } = await showRowsFirst();
        const client = createSyncClient({
          collections: [todosCollection],
          dbAdapter: openAdapter(),
          syncAdapter: createFirestoreSyncAdapter({ db: firestore as never, collections: [result] }),
        });
        const list = stage.list("This device");
        client.subscribePullState(({ todos }) => {
          if (todos.caughtUp) list.log("Everything is here");
        });
        client.liveQuery({
          query: () => client.collections.todos.getMany(),
          onData: (rows) => list.log(`${rows.length} todos`),
        });
        const button = stage.button("Sync for the first time", () => {
          button.disabled = true;
          client.startSync();
        });
      },
    },
  ],
});
