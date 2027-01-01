import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";
import { defineDemo, pretend } from "ez-demo";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { frameworkGlobals } from "./globals";
import { lines, newTodo } from "~/todos";
import { withServer } from "./shared/src/rest";
import { todosCollection } from "./shared/src/setup";

/** The client that the guide sets up, and a server for it. */
async function setUp() {
  const { server, parts } = withServer();
  pretend({ todosCollection, ...parts, ...frameworkGlobals });
  pretend(await import("./set-up/src/sync"));
  return { server };
}

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "The app",
      hint: "Every part of this app is a component from the guide. Add todos, search them, and stop sync.",
      async run(stage) {
        const { server } = await setUp();
        const { showApp } = await import("./parts");
        await showApp(stage);
        stage.button("Add on the server", () => server.write(newTodo()));
        const there = stage.list("Server");
        server.onChange(() => there.show(lines(server.rows())));
      },
    },
    {
      title: "First sync",
      hint: "Nothing shows until there is something to show. The server has four todos for this device.",
      async run(stage) {
        const { server } = await setUp();
        const { firstSync } = await import("./parts");
        const { Todos, SyncController } = await firstSync();
        for (let count = 0; count < 4; count++) server.write(newTodo());
        const button = stage.button("Sync for the first time", () => {
          button.disabled = true;
          stage.mount(SyncController);
        });
        stage.mount(Todos, "block");
      },
    },
    {
      title: "One client per user",
      hint: "Ada and Grace each have their own database. Add a todo for one, then sign in as the other.",
      async run(stage) {
        const firestore = getFirestore();
        pretend({
          createSqlJsDBStorage,
          createDrizzleSqliteDBAdapter,
          createFirestoreSyncAdapter,
          defineFirestoreCollectionSyncAdapterConfig,
          todosCollection,
          firestore,
          todoHandlers: {
            resolveRemoteId: (event: { type: string; id?: unknown; data?: { id: string } }) =>
              String(event.type === "delete" ? event.id : event.data!.id),
            createCheckpoint: () => null,
          },
          getAuth,
          onAuthStateChanged,
          ...frameworkGlobals,
        });
        const { userRoot } = await import("./parts");
        stage.mount(await userRoot(), "block");
      },
    },
  ],
});
