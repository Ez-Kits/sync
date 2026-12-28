/**
 * What the package does on the real engine: run in Node.js by `tests-native`, and on an emulator
 * and a simulator by the app of this folder. Throws at the first thing that is wrong.
 */
import type * as Sync from "../src/index.ts";
import type { ChangeEvent, SyncAdapter } from "../src/index.ts";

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

function equal(actual: unknown, expected: unknown, what: string): void {
  const [is, should] = [JSON.stringify(actual), JSON.stringify(expected)];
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
  const seats = syncCollection<Seat>("seats", ["row", "place"]);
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
