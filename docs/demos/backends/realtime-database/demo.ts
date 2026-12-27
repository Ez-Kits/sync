import { createSyncClient } from "@ez-kits/sync-client-core";
import {
  createRealtimeDBSyncAdapter,
  defineRealtimeDBCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-realtime-db";
import { defineDemo, pretend } from "ez-demo";
import { getDatabase, serverTimestamp } from "firebase/database";
import { firebaseDemo } from "~/firebase-demo";
import { newTodo, type Todo } from "~/todos";
import onlyWhatChanged from "./pull-only-what-changed/src/example";
import { openAdapter, todosCollection } from "./shared/src/setup";
import showRowsFirst from "./show-rows-on-the-first-sync/src/example";
import smallest from "./the-smallest-setup/src/example";

type Database = ReturnType<typeof getDatabase>;
const consoleOf = (database: Database) => ({
  docs: () => Object.values((database.read("todos") ?? {}) as Record<string, Todo>),
  add: (todo: Todo) => database.write({ [`todos/${todo.id}`]: { ...todo, updatedAt: serverTimestamp() } }),
  listen: (listener: () => void) => void database.listeners.add(listener),
});
const required = {
  collectionConfig: todosCollection,
  collectionPath: "todos",
  resolveRemoteId: (event: { type: string; id?: unknown; data?: { id: string } }) =>
    String(event.type === "delete" ? event.id : event.data!.id),
  createCheckpoint: () => null,
};
const globals = () => ({
  createSyncClient,
  createRealtimeDBSyncAdapter,
  // The guide's shorter examples leave out what the first one already shows.
  defineRealtimeDBCollectionSyncAdapterConfig: (options: object) =>
    defineRealtimeDBCollectionSyncAdapterConfig({ ...required, ...options } as never),
  firebaseConfig: {},
  todosCollection,
  dbAdapter: openAdapter(),
});
const openClient = (database: Database, config: never) =>
  createSyncClient({
    collections: [todosCollection],
    dbAdapter: openAdapter(),
    syncAdapter: createRealtimeDBSyncAdapter({ db: database as never, collections: [config] }) as never,
  });

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "Smallest setup",
      hint: "The adapter from npm, with a database that lives in this page. A deleted todo stays there as a tombstone.",
      async run(stage) {
        pretend(globals());
        const { client, database } = await smallest();
        firebaseDemo(stage, client, consoleOf(database), "Realtime Database");
      },
    },
    {
      title: "Only what changed",
      hint: "This setup listens from its checkpoint on. The server sets the time of every change.",
      async run(stage) {
        const database = getDatabase();
        pretend(globals());
        const { result } = await onlyWhatChanged();
        firebaseDemo(stage, openClient(database, result as never), consoleOf(database), "Realtime Database");
      },
    },
    {
      title: "Rows first",
      hint: "The database already has 60 todos and a counter. The newest 50 show before the rest arrive.",
      async run(stage) {
        const database = getDatabase();
        database.delay = 400;
        const todos = Array.from({ length: 60 }, (_, index) => ({
          ...newTodo(`Star ${index + 1}`),
          id: `todo-${index + 1}`,
          updatedAt: index + 1,
        }));
        database.write({
          todos: Object.fromEntries(todos.map((todo) => [todo.id, todo])),
          "counts/todos": todos.length,
        });
        pretend(globals());
        const { result } = await showRowsFirst();
        const client = openClient(database, result as never);
        const list = stage.list("This device");
        let counted = false;
        client.subscribePullState(({ todos }) => {
          if (todos.progress.total && !counted) list.log(`${todos.progress.total} to expect`);
          counted ||= Boolean(todos.progress.total);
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
