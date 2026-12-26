import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { defineDemo, pretend } from "ez-demo";
import { newTodo } from "~/todos";
import { milestones, sessions, sets, settings, tables } from "./extra-tables";
import bulkWrites from "./bulk-writes/src/example";
import { openStorage } from "./shared/src/setup";
import transaction from "./transactions/src/example";
import { todosCollection } from "./with-drizzle/src/example";
import writeRecords from "./write-records/src/example";

/** A client with the guide's own collection and the others that it mentions. */
async function openClient() {
  pretend({ integer, primaryKey, sqliteTable, text, defineDrizzleCollection });
  const { itemsCollection } = await import("./composite-primary-keys/src/example");
  const collections = [
    todosCollection,
    itemsCollection,
    defineDrizzleCollection({ name: "settings", table: settings }),
    defineDrizzleCollection({ name: "sets", table: sets }),
    defineDrizzleCollection({ name: "sessions", table: sessions }),
    defineDrizzleCollection({ name: "milestones", table: milestones }),
  ];
  const dbStorage = openStorage((db) => tables(db));
  const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections });
  const client = createSyncClient({ collections, dbAdapter });
  pretend({ client });
  return client;
}

export default defineDemo({
  tabs: [
    {
      title: "Write records",
      hint: "Runs the four writes in the guide: insert, update, upsert and delete.",
      async run(stage) {
        const client = await openClient();
        stage.button("Run it", async () => {
          const todo = newTodo();
          pretend({ id: todo.id });
          await client.collections.todos.insert(todo);
          await writeRecords();
        });
        const saved = stage.list("What was written");
        client.subscribe((events) => {
          for (const { type, collection } of events) saved.log(`${type} in ${collection}`);
        });
        const list = stage.list("Todos");
        client.liveQuery({
          query: (db) => db.select().from(todosCollection.adapterConfig.table),
          onData: (rows) => list.show(rows.map((row) => String(row.title))),
        });
      },
    },
    {
      title: "Many at once",
      hint: "Each call writes all of its records, or none of them.",
      async run(stage) {
        const client = await openClient();
        let from = 0;
        stage.button("Run it", async () => {
          const rows = [1, 2, 3].map((number) => ({
            id: `set-${from + number}`,
            reps: number * 5,
            updatedAt: Date.now(),
          }));
          from += 3;
          pretend({ sets: client.collections.sets, rows, id: rows[0]!.id, ids: [rows[2]!.id] });
          await bulkWrites();
        });
        const saved = stage.list("Sets, after insert, update, upsert and delete");
        client.liveQuery({
          query: (db) => db.select().from(sets),
          onData: (all) => saved.show(all.map((row) => `${row.id}: ${row.reps} reps`)),
        });
      },
    },
    {
      title: "Transaction",
      hint: "Finishes a session and adds a milestone, together.",
      async run(stage) {
        const client = await openClient();
        stage.button("Run it", async () => {
          const id = crypto.randomUUID();
          pretend({ id });
          await client.collections.sessions.insert({ id, status: "open", updatedAt: Date.now() });
          await transaction();
        });
        const both = [stage.list("Sessions"), stage.list("Milestones")] as const;
        client.liveQuery({
          query: (db) => db.select().from(sessions),
          onData: (rows) => both[0].show(rows.map((row) => `Session is ${row.status}`)),
        });
        client.liveQuery({
          query: (db) => db.select().from(milestones),
          onData: (rows) => both[1].show(rows.map((row) => `Reached a ${row.kind}`)),
        });
      },
    },
    {
      title: "Two-part key",
      hint: "Each item belongs to a list and a position. The guide's code renames one, reads it and deletes it.",
      async run(stage) {
        const client = await openClient();
        const { default: useKeys } = await import("./composite-primary-keys/src/example-3");
        const items = stage.list("Items");
        client.liveQuery({
          collections: ["items"],
          query: (db, schema) => db.select().from(schema.items),
          onData: (rows) => items.show(rows.map((row) => `${row.listId}, ${row.position}: ${row.label}`)),
        });
        await client.collections.items.insertMany([
          { listId: "l1", position: 1, label: "Egg" },
          { listId: "l1", position: 2, label: "Milk" },
        ]);
        const button = stage.button("Run it", async () => {
          button.disabled = true;
          const { item } = await useKeys();
          stage.say(`Read ${item.label}, then deleted it`);
        });
      },
    },
  ],
});
