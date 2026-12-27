import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createFirestoreSyncAdapter,
  defineFirestoreCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-firestore";
import { createSqlJsDBStorage } from "@ez-kits/sync-client-storage-sqljs";
import { defineDemo, make, pretend } from "ez-demo";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { type ComponentType, createElement, type ReactNode, useEffect, useState } from "react";
import { lines, newTodo } from "~/todos";
import { withServer } from "./shared/src/rest";
import { todosCollection } from "./shared/src/setup";
import { SignIn, userApp } from "./user-app";

/** The client that the guide sets up, and a server for it. */
async function setUp() {
  const { server, parts } = withServer();
  pretend({ todosCollection, ...parts, useEffect, useState });
  const sync = await import("./set-up/src/sync");
  pretend(sync);
  return { server, sync };
}

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "The app",
      hint: "Every part of this app is a component from the guide. Add todos, search them, and stop sync.",
      async run(stage) {
        const { server } = await setUp();
        stage.add(make("div", "mounted block")).id = "root";
        await import("./set-up/src/main");
        stage.button("Add on the server", () => server.write(newTodo()));
        const there = stage.list("Server");
        server.onChange(() => there.show(lines(server.rows())));
      },
    },
    {
      title: "First sync",
      hint: "Nothing shows until there is something to show. The server has four todos for this device.",
      async run(stage) {
        const { server, sync } = await setUp();
        const { Spinner, Onboarding } = await import("./files/src/App");
        const { default: OpenTodos } = await import("./read-data-with-uselivequery/src/example");
        const { default: Todos } = await import("./show-the-first-sync/src/example");
        pretend({ Spinner, Onboarding, OpenTodos });
        for (let count = 0; count < 4; count++) server.write(newTodo());
        const { default: SyncController } = await import("./start-sync/src/example");
        const button = stage.button("Sync for the first time", () => {
          button.disabled = true;
          stage.mount(wrap(sync.SyncClientProvider, SyncController));
        });
        stage.mount(wrap(sync.SyncClientProvider, Todos), "block");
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
          useEffect,
          useState,
          SignIn,
        });
        const sync = await import("./one-client-per-user/src/sync");
        const { default: Root } = await import("./one-client-per-user/src/example");
        pretend({ SyncClientProvider: sync.SyncClientProvider, App: userApp(sync) });
        stage.mount(Root, "block");
      },
    },
  ],
});

function wrap(Provider: ComponentType<{ children: ReactNode }>, Inside: ComponentType) {
  return () => createElement(Provider, null, createElement(Inside));
}
