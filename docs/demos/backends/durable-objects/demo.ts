import { createSyncClient } from "@ez-kits/sync-client-core";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createDurableObjectSyncAdapter } from "@ez-kits/sync-durable-object/client";
import { defineDemo, pretend, type Stage } from "ez-demo";
import { deploy } from "~/cloudflare";
import { newTodo } from "~/todos";
import worker, { SyncObject } from "./3-the-worker-authenticate-then-route/worker/index";
import startClient from "./5-the-client/src/example";
import withPreview from "./7-preview-and-count/src/example";
import { listsCollection, listTodosCollection, todosCollection } from "./collections";
import { SyncObject as ListsObject } from "./delete-rows-together/worker/sync-object";
import { openStorage, todos } from "./shared/src/setup";

const url = "https://my-app.example.com/api/sync";
const cloudflare = deploy(url, worker, "SYNC", SyncObject);
const listsUrl = "https://lists.example.com/api/sync";
deploy(listsUrl, worker, "SYNC", ListsObject);

const openAdapter = () =>
  createDrizzleSqliteDBAdapter({ dbStorage: openStorage(), collections: [todosCollection] });

/** Another device, with the lists of "Delete rows together". Its tables have no foreign key. */
function openListsClient(stage: Stage, uid: string) {
  const collections = [listsCollection, listTodosCollection];
  const client = createSyncClient({
    collections,
    dbAdapter: createDrizzleSqliteDBAdapter({
      dbStorage: openStorage(async (db) => {
        for (const sql of [
          "CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
          "CREATE TABLE todos (id TEXT PRIMARY KEY, listId TEXT NOT NULL, title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL)",
        ])
          await db.exec({ sql, params: [], method: "run" });
      }),
      collections,
    }),
    syncAdapter: createDurableObjectSyncAdapter({ url: listsUrl, collections, getToken: async () => uid }),
  });
  stage.onStop(() => client.stopSync());
  client.startSync();
  return client;
}

/** The guide's client, signed in as someone new. */
async function openClient(stage: Stage) {
  const uid = crypto.randomUUID();
  const getToken = async () => uid;
  const collections = [todosCollection];
  pretend({ auth: { currentUser: { getIdToken: getToken } }, dbAdapter: openAdapter() });
  const { client } = await startClient();
  stage.onStop(() => client.stopSync());

  /** Another device of the same user, with the guide's preview and count. */
  const openOther = async () => {
    pretend({
      createDurableObjectSyncAdapter: (options: object) =>
        createDurableObjectSyncAdapter({ url, collections, getToken, ...options }),
    });
    const { result } = await withPreview();
    const other = createSyncClient({ collections, dbAdapter: openAdapter(), syncAdapter: result });
    stage.onStop(() => other.stopSync());
    return other as unknown as typeof client;
  };
  const object = (await cloudflare.object(uid)) as unknown as InstanceType<typeof SyncObject>;
  return { client, openOther, object };
}
type Client = Awaited<ReturnType<typeof openClient>>["client"];

function show(stage: Stage, client: Pick<Client, "liveQuery" | "collections">, title: string) {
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
        const other = await openOther();
        const row = stage.row();
        stage.button("Add on the laptop", () => client.collections.todos.insert(newTodo()), row);
        stage.button("Add on the phone", () => other.collections.todos.insert(newTodo()), row);
        show(stage, client, "Laptop");
        show(stage, other, "Phone");
        other.startSync();
      },
    },
    {
      title: "Rejected write",
      hint: "The object rejects a title of more than 500 letters, and still takes the other todos.",
      async run(stage) {
        const { client, object } = await openClient(stage);
        const row = stage.row();
        stage.button("Add a short title", () => client.collections.todos.insert(newTodo()), row);
        stage.button("Add 600 letters", () => client.collections.todos.insert(newTodo("a".repeat(600))), row);
        client.subscribePendingWrites(({ rejected }) => {
          if (rejected) stage.say(`${rejected} rejected`);
        });
        const inside = stage.list("In the object");
        object.onCommitted = () => inside.show(object.db.select().from(todos).all().map((todo) => todo.title));
      },
    },
    {
      title: "Preview and count",
      hint: "This user has 1,200 todos. A new device shows 50 at once, knows the total, and then gets the rest.",
      async run(stage) {
        const { openOther, object } = await openClient(stage);
        object.importRows(
          Array.from({ length: 1200 }, (_, index) => ({
            collection: "todos",
            id: `todo-${index}`,
            rev: 1,
            data: { ...newTodo(`Star ${index}`), id: `todo-${index}` },
          })),
        );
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
    {
      title: "Delete rows together",
      hint: "The phone has a list with three todos. Delete the list, and the object deletes its todos everywhere.",
      async run(stage) {
        const uid = crypto.randomUUID();
        const [laptop, phone] = [openListsClient(stage, uid), openListsClient(stage, uid)];
        const list = { id: crypto.randomUUID(), name: "Stars" };
        await laptop.collections.lists.insert(list);
        for (let index = 0; index < 3; index++)
          await laptop.collections.todos.insert({ ...newTodo(), listId: list.id });
        const button = stage.button("Delete the list on the laptop", async () => {
          button.disabled = true;
          await laptop.collections.lists.delete(list.id);
        });
        const there = stage.list("Phone");
        phone.liveQuery({
          collections: ["todos"],
          query: () => phone.collections.todos.getMany(),
          onData: (rows: { title: string }[]) => there.show(rows.map((row) => row.title)),
        });
      },
    },
  ],
});
