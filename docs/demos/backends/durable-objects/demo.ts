import { createSyncClient } from "@ez-kits/sync-client-core";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createDurableObjectSyncAdapter } from "@ez-kits/sync-durable-object/client";
import { defineDemo, pretend, type Stage } from "ez-demo";
import { deploy } from "~/cloudflare";
import worker, { SyncObject } from "./3-the-worker-authenticate-then-route/worker/index";
import startClient from "./5-the-client/src/example";
import withPreview from "./7-preview-and-count/src/example";
import { listsCollection, todosCollection } from "./collections";
import { openStorage } from "./shared/src/setup";

const url = "https://my-app.example.com/api/sync";
const cloudflare = deploy(url, worker, "SYNC", SyncObject);

const openAdapter = (collections: object[]) =>
  createDrizzleSqliteDBAdapter({
    dbStorage: openStorage(async (db) => {
      for (const sql of [
        "CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
        "CREATE TABLE todos (id TEXT PRIMARY KEY, list_id TEXT NOT NULL, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)",
      ])
        await db.exec({ sql, params: [], method: "run" });
    }),
    collections,
  } as never);

/** The guide's client, signed in as someone new. */
async function openClient(stage: Stage) {
  const uid = crypto.randomUUID();
  const getToken = async () => uid;
  const collections = [listsCollection, todosCollection];
  pretend({ auth: { currentUser: { getIdToken: getToken } }, dbAdapter: openAdapter(collections) });
  const { client } = await startClient();
  stage.onStop(() => client.stopSync());

  /** Another device of the same user, with the guide's preview and count. */
  const openOther = async () => {
    pretend({
      createDurableObjectSyncAdapter: (options: object) =>
        createDurableObjectSyncAdapter({ url, collections, getToken, ...options }),
    });
    const { result } = await withPreview();
    const other = createSyncClient({ collections, dbAdapter: openAdapter(collections), syncAdapter: result });
    stage.onStop(() => other.stopSync());
    return other as unknown as typeof client;
  };
  const object = (await cloudflare.object(uid)) as unknown as InstanceType<typeof SyncObject>;
  return { client, openOther, object };
}
type Client = Awaited<ReturnType<typeof openClient>>["client"];

let count = 0;
const newTodo = (listId: string, title = `Todo ${++count}`) => ({ id: crypto.randomUUID(), listId, title, done: 0 });

function show(stage: Stage, client: Client, title: string) {
  const list = stage.list(title);
  client.liveQuery({
    collections: ["todos"],
    query: () => client.collections.todos.getMany(),
    onData: (rows: { title: string }[]) => list.show(rows.map((row) => row.title).sort()),
  });
}

export default defineDemo({
  tabs: [
    {
      title: "Two devices",
      hint: "The guide's Worker and Durable Object run in this page. Both devices keep a socket open to them.",
      async run(stage) {
        const { client, openOther } = await openClient(stage);
        const list = { id: crypto.randomUUID(), name: "Stars" };
        await client.collections.lists.insert(list);
        await client.collections.todos.insert(newTodo(list.id));
        const other = await openOther();
        const row = stage.row();
        stage.button("Add on the laptop", () => client.collections.todos.insert(newTodo(list.id)), row);
        stage.button("Add on the phone", () => other.collections.todos.insert(newTodo(list.id)), row);
        const button = stage.button(
          "Delete the whole list",
          async () => {
            button.disabled = true;
            await client.collections.lists.delete(list.id);
          },
          row,
        );
        show(stage, client, "Laptop");
        show(stage, other, "Phone");
        other.startSync();
      },
    },
    {
      title: "Refused write",
      hint: "The object refuses a title of more than 500 letters, and still takes the other todos.",
      async run(stage) {
        const { client, object } = await openClient(stage);
        const list = { id: crypto.randomUUID(), name: "Stars" };
        await client.collections.lists.insert(list);
        const row = stage.row();
        stage.button("Add a short title", () => client.collections.todos.insert(newTodo(list.id)), row);
        stage.button(
          "Add 600 letters",
          () => client.collections.todos.insert(newTodo(list.id, "a".repeat(600))),
          row,
        );
        client.subscribePendingWrites(({ rejected }) => {
          if (rejected) stage.say(`${rejected} refused`);
        });
        const inside = stage.list("In the object");
        object.onCommitted = () => inside.show(object.db.query.todos.findMany().sync().map((todo) => todo.title));
      },
    },
    {
      title: "Preview and count",
      hint: "This user has 1,200 todos. A new device shows 50 at once, knows the total, and then gets the rest.",
      async run(stage) {
        const { openOther, object } = await openClient(stage);
        object.importRows([
          { collection: "lists", id: "stars", rev: 1, data: { id: "stars", name: "Stars" } },
          ...Array.from({ length: 1200 }, (_, index) => ({
            collection: "todos",
            id: `todo-${index}`,
            rev: 1,
            data: { id: `todo-${index}`, listId: "stars", title: `Star ${index}`, done: 0 },
          })),
        ]);
        const other = await openOther();
        const list = stage.list("New device");
        let total: number | undefined;
        other.subscribePullState(({ todos }) => {
          if (todos.progress.total !== total) list.log(`${(total = todos.progress.total)} to download`);
          if (todos.caughtUp) list.log("Everything is here");
        });
        other.liveQuery({
          collections: ["todos"],
          query: () => other.collections.todos.getMany(),
          onData: (rows: unknown[]) => list.log(`${rows.length} todos`),
        });
        const button = stage.button("Sync the new device", () => {
          button.disabled = true;
          other.startSync();
        });
      },
    },
  ],
});
