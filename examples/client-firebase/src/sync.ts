import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import {
  createRealtimeDBSyncAdapter,
  defineRealtimeDBCollectionSyncAdapterConfig,
} from "@ez-kits/sync-client-firebase/sync-realtime-db";
import { orderByChild, query, ref, startAt } from "firebase/database";
import { todos } from "./db/schema.ts";
import { dbStorage } from "./db/storage.ts";
import { database } from "./firebase.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const collections = [todosCollection];

const syncAdapter = createRealtimeDBSyncAdapter({
  db: database,
  collections: [
    defineRealtimeDBCollectionSyncAdapterConfig({
      collectionConfig: todosCollection,
      // Each todo is the node `todos/<id>`.
      collectionPath: "todos",
      resolveRemoteId: (event) => (event.type === "delete" ? event.id : event.data.id),
      // Listen only to todos changed since the last one this device saw. `startAt` includes
      // the checkpoint itself, so a todo with the same `updatedAt` is never missed.
      buildPullQuery: ({ db, collectionPath, checkpoint }) =>
        query(ref(db, collectionPath), orderByChild("updatedAt"), startAt(checkpoint ?? 0)),
      createCheckpoint: () => 0,
      createPullCheckpoint: ({ snapshot, previousCheckpoint }) =>
        Math.max(previousCheckpoint ?? 0, Number(snapshot.val()?.updatedAt ?? 0)),
      // A delete leaves a tombstone, so devices that were offline learn about it. Give it a
      // newer `updatedAt` so the query above delivers it.
      serializeDelete: (_id, { deletedAt }) => ({ deleted: true, deletedAt, updatedAt: deletedAt }),
    }),
  ],
});

export const client = createSyncClient({
  collections,
  dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections }),
  syncAdapter,
});

client.startSync();
