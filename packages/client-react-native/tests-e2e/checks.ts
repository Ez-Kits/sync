/**
 * What the package does on the real engine: run in Node.js by `tests-native`, and on an emulator
 * and a simulator by the app of this folder. Throws at the first thing that is wrong.
 */
import type * as Sync from "../src/index.ts";
import type * as SyncDrizzle from "../src/drizzle.ts";
import type { ChangeEvent, ExpoSqliteConnection, SyncAdapter } from "../src/index.ts";
import { and, count, desc, eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

interface Todo {
  id: string;
  title: string;
  done: boolean;
  tags?: string[] | null;
}
interface Seat {
  row: string;
  place: number;
  taken: boolean;
}

/** JSON with the fields of objects in order. */
const describe = (value: unknown) =>
  JSON.stringify(value, (_, part: unknown) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1)))
      : part,
  );

function equal(actual: unknown, expected: unknown, what: string): void {
  const [is, should] = [describe(actual), describe(expected)];
  if (is !== should) throw new Error(`${what}: got ${is}, not ${should}`);
}

/** Resolves with the first value that `matches`. */
export function until<T>(
  observe: (listener: (value: T) => void) => () => void,
  matches: (value: T) => boolean,
  what: string,
): Promise<T> {
  return new Promise((done, fail) => {
    const seen: T[] = [];
    const timer = setTimeout(() => {
      stop();
      fail(new Error(`${what}: never came, only ${JSON.stringify(seen)}`));
    }, 20_000);
    let stop = () => {};
    let isDone = false;
    const listen = (value: T) => {
      seen.push(value);
      if (isDone || !matches(value)) return;
      isDone = true;
      clearTimeout(timer);
      stop();
      done(value);
    };
    stop = observe(listen);
    if (isDone) stop();
  });
}

/** A server in memory: a log of changes, and the devices that listen to it. */
class Server {
  readonly log: ChangeEvent[] = [];
  private readonly listeners = new Set<() => void>();
  /** Writes do not get through, while changes still come. */
  isBusy = false;
  refuse: (event: ChangeEvent) => string | undefined = () => undefined;

  constructor(private readonly PushRejectedError: typeof Sync.PushRejectedError) {}

  save(events: ChangeEvent[]): void {
    for (const event of events) {
      const reason = this.refuse(event);
      if (reason) throw new this.PushRejectedError(reason);
    }
    this.log.push(...events);
  }

  private publish(): void {
    for (const listener of this.listeners) listener();
  }

  adapter(): SyncAdapter {
    return {
      pull: ({ checkpoint, commitChanges, onCaughtUp }) => {
        let at = (checkpoint?.todos as number | undefined) ?? 0;
        const deliver = () => {
          const changes = this.log.slice(at);
          at = this.log.length;
          commitChanges({ changes, checkpoint: { todos: at } });
          onCaughtUp?.();
        };
        deliver();
        this.listeners.add(deliver);
        return () => this.listeners.delete(deliver);
      },
      push: async ({ events, commitChanges }) => {
        if (this.isBusy) throw new Error("the server is busy");
        this.save(events);
        await commitChanges({ events });
        this.publish();
      },
    };
  }
}

export async function runChecks(sync: typeof Sync): Promise<void> {
  const { createSyncClient, syncCollection } = sync;
  const todos = syncCollection<Todo>("todos");
  const seats = syncCollection<Seat>("seats", { key: ["row", "place"] });
  const collections = [todos, seats];
  const database = `checks-${Date.now()}.db`;

  // On the device only.
  let client = createSyncClient({ database, collections });
  const milk: Todo = { id: "a", title: 'Milk "1 l"\n🥛', done: false, tags: ["shop"] };
  await client.collection(todos).insert(milk);
  await client.write((writes) => {
    writes.insert(todos, { id: "b", title: "Bread", done: false });
    writes.insert(seats, { row: "A", place: 1, taken: true });
  });
  await client.collection(todos).update({ id: "a", done: true, tags: null });
  equal(
    await client.collection(todos).get("a"),
    { done: true, id: "a", tags: null, title: milk.title },
    "an updated row",
  );
  equal((await client.collection(todos).all()).length, 2, "all rows");
  const seat = client.collection(seats);
  equal(await seat.get({ row: "A", place: 1 }), { place: 1, row: "A", taken: true }, "a seat");
  await seat.delete({ row: "A", place: 1 });
  equal(await seat.get({ row: "A", place: 1 }), undefined, "a deleted seat");
  let error = "";
  await client
    .collection(todos)
    .insert({ title: "no id" } as Todo)
    .catch((reason: Error) => (error = reason.message));
  if (!error) throw new Error("a row without its key was saved");

  // The data is still there after the app was closed.
  await client.close();
  client = createSyncClient({ database, collections });
  equal((await client.collection(todos).all()).length, 2, "rows after opening again");
  await client.close();

  // Two devices and a server.
  const server = new Server(sync.PushRejectedError);
  const phone = createSyncClient({ database: null, collections, servers: [server.adapter()] });
  const tablet = createSyncClient({
    database: null,
    collections,
    servers: [server.adapter()],
    resolveConflict: async ({ remote, local }) => {
      server.isBusy = false;
      if (remote.type === "delete") return "remote";
      // Its own write, back before the server's answer.
      if (local.title.includes(remote.data.title)) return "local";
      return { data: { ...local, title: `${local.title} and ${remote.data.title}` } };
    },
  });
  phone.start();
  tablet.start();
  await phone.collection(todos).insert(milk);
  const onTablet = tablet.collection(todos);
  await until<Todo[]>(
    (listener) => onTablet.observe(listener),
    (rows) => rows[0]?.title === milk.title,
    "the phone's todo on the tablet",
  );
  await until<Sync.PullState>(
    (listener) => onTablet.observePullState(listener),
    (state) => state.caughtUp && state.available,
    "the tablet catching up",
  );

  // Both change one record while the tablet does not sync.
  tablet.pause();
  await onTablet.update({ id: "a", title: "tablet" });
  await phone.collection(todos).update({ id: "a", title: "phone" });
  const nothingWaits = (one: Sync.SyncClient) =>
    until<number>(
      (listener) => one.observePendingWrites(listener),
      (count) => count === 0,
      "an empty outbox",
    );
  await nothingWaits(phone);
  // Until the tablet has seen the conflict: its write could be first otherwise.
  server.isBusy = true;
  tablet.start();
  await until<Todo | undefined>(
    (listener) => phone.collection(todos).observeRow("a", listener),
    (row) => row?.title === "tablet and phone",
    "the merged title on the phone",
  );
  await nothingWaits(tablet);

  // A write that the server refuses.
  server.refuse = (event) =>
    event.type !== "delete" && event.data.title === "bad" ? "not allowed" : undefined;
  const refused = until<Sync.SyncEvent>(
    (listener) => phone.subscribe(listener),
    (event) => event.type === "writeRejected",
    "a refused write",
  );
  await phone.collection(todos).insert({ id: "c", title: "bad", done: false });
  const event = (await refused) as Extract<Sync.SyncEvent, { type: "writeRejected" }>;
  equal([event.collection, event.reason], ["todos", "not allowed"], "the refusal");
  equal(await phone.rejectedWrites(), [event.writeId], "the refused writes");
  await phone.discard(event.writeId);
  await nothingWaits(phone);
  await Promise.all([phone.close(), tablet.close()]);
}

const tasks = sqliteTable("tasks", {
  id: text().primaryKey(),
  list: text().notNull(),
  title: text().notNull(),
  done: integer({ mode: "boolean" }).notNull(),
  tags: text({ mode: "json" }).$type<string[]>(),
});
const lists = sqliteTable("lists", { id: text().primaryKey(), title: text().notNull() });
const TABLES = [
  "CREATE TABLE tasks (id TEXT PRIMARY KEY, list TEXT NOT NULL, title TEXT NOT NULL, done INTEGER NOT NULL, tags TEXT)",
  "CREATE TABLE lists (id TEXT PRIMARY KEY, title TEXT NOT NULL)",
];

/** Tables, live queries, Drizzle, and the app's own database, which `connect` opens. */
export async function runDatabaseChecks(
  sync: typeof Sync,
  { createDrizzle, drizzleCollection }: typeof SyncDrizzle,
  connect: (name: string) => Promise<ExpoSqliteConnection>,
): Promise<void> {
  const taskRows = drizzleCollection("tasks", tasks);
  const listRows = drizzleCollection("lists", lists);
  const collections = [taskRows, listRows];
  const server = new Server(sync.PushRejectedError);
  const phone = sync.createSyncClient({
    database: null,
    collections,
    migrations: TABLES,
    servers: [server.adapter()],
  });
  const db = createDrizzle(phone);
  const milk = { id: "a", list: "l", title: "Milk", done: false, tags: ["shop"] };
  await phone.write((writes) => {
    writes.insert(listRows, { id: "l", title: "Home" });
    writes.insert(taskRows, milk);
    writes.insert(taskRows, { id: "b", list: "l", title: "Bread", done: true, tags: null });
  });
  equal(
    await phone.query("SELECT id, done FROM tasks WHERE done = ?", [true]),
    [{ id: "b", done: 1 }],
    "a query",
  );
  equal(await db.select().from(tasks).where(eq(tasks.done, false)), [milk], "a Drizzle query");
  equal(
    await db
      .select({ title: lists.title, task: tasks.title })
      .from(tasks)
      .innerJoin(lists, eq(tasks.list, lists.id))
      .orderBy(desc(tasks.title)),
    [
      { title: "Home", task: "Milk" },
      { title: "Home", task: "Bread" },
    ],
    "a join of columns with one name",
  );
  let refused = "";
  await phone.query("DELETE FROM tasks").catch((error: Error) => (refused = error.message));
  if (!refused) throw new Error("a query could write");

  // The same data in a database that the app opened.
  const connection = await connect(`checks-own-${Date.now()}.db`);
  for (const table of TABLES) await connection.execAsync(table);
  const tablet = sync.createSyncClient({
    database: sync.expoSqliteAdapter(connection),
    collections,
    servers: [server.adapter()],
  });
  const read = async (sql: string) => {
    const statement = await connection.prepareAsync(sql);
    const result = await statement.executeForRawResultAsync([]);
    const rows = await result.getAllAsync();
    await statement.finalizeAsync();
    return rows;
  };
  phone.start();
  tablet.start();
  const isLastTask = and(eq(tasks.done, false), eq(tasks.title, "Eggs"));
  const eggs = until<{ total: number }[]>(
    (onData) =>
      phone.liveQuery({
        collections: [taskRows],
        query: () => db.select({ total: count() }).from(tasks).where(isLastTask),
        onData,
      }),
    ([row]) => row?.total === 1,
    "the tablet's task in the phone's live query",
  );
  await until<unknown[]>(
    (onData) =>
      tablet.liveQuery({
        collections: [taskRows],
        query: () => read("SELECT id, done, tags FROM tasks ORDER BY id"),
        onData,
      }),
    (rows) => JSON.stringify(rows) === '[["a",0,"[\\"shop\\"]"],["b",1,null]]',
    "the phone's tasks in the tablet's own database",
  );
  const onTablet = tablet.collection(taskRows);
  await onTablet.insert({ id: "c", list: "l", title: "Eggs", done: false, tags: [] });
  await eggs;
  equal(await onTablet.get("a"), milk, "a row of the app's database");
  // Nothing of a write that fails stays.
  let failed = "";
  await tablet
    .write((writes) => {
      writes.delete(taskRows, "a");
      writes.insert(taskRows, { id: "d", list: "l", done: false } as never);
    })
    .catch((error: Error) => (failed = error.message));
  if (!failed) throw new Error("a row without its title was saved");
  equal(await read("SELECT count(*) FROM tasks"), [[3]], "the rows after a failed write");
  await Promise.all([phone.close(), tablet.close()]);
}
