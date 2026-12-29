import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  createSyncClient,
  type DatabaseAdapter,
  durableObject,
  type SyncClient,
  syncCollection,
} from "../src";
import {
  appState,
  opened,
  pullState,
  receive,
  refuse,
  reply,
  sent,
  settle,
  showApp,
  take,
  takeCall,
} from "./native.ts";

interface Todo {
  id: string;
  title: string;
  done?: boolean;
}
interface Member {
  group: string;
  user: number;
  role?: string;
}

const todos = syncCollection<Todo>("todos");
const members = syncCollection<Member>("members", { key: ["group", "user"] });

async function openClient(config: Partial<Parameters<typeof createSyncClient>[0]> = {}) {
  const client = createSyncClient({ database: null, collections: [todos, members], ...config });
  return { client, ...(await opened()) };
}

test("opens a client with its collections and servers", async () => {
  const client = createSyncClient({
    database: "app.db",
    collections: [todos, members, syncCollection<{ code: string }>("tags", { key: "code" })],
    servers: [durableObject({ url: "https://a.example/sync", token: () => "t" })],
  });
  const { open } = await opened({ todos: { ...pullState, available: true, lastPulledAt: 5 } });
  expect(open).toMatchObject({
    database: "app.db",
    collections: [
      { name: "todos", key: ["id"] },
      { name: "members", key: ["group", "user"] },
      { name: "tags", key: ["code"] },
    ],
    servers: [{ kind: "durableObject", url: "https://a.example/sync" }],
    resolves: false,
  });
  await client.ready;
  expect(client.collection(todos).pullState).toMatchObject({ available: true, lastPulledAt: 5 });
  expect(() => client.collection(syncCollection("notes"))).toThrow('"notes" is not a collection');
});

test("tells why a client cannot open", async () => {
  const client = createSyncClient({ database: "app.db", collections: [todos] });
  await refuse(await take("open"), "disk full");
  await expect(client.ready).rejects.toThrow("disk full");
  // The engine answers the calls to it with the same reason.
  client.start();
  await refuse(await takeCall("start"), "disk full");
});

test("reads and writes a collection", async () => {
  const { client } = await openClient();
  const rows = client.collection(todos);
  const finish = async (write: Promise<void>) => {
    const message = await takeCall("write");
    await reply(message);
    await write;
    return message.call;
  };
  expect(await finish(rows.insert({ id: "a", title: "one" }))).toEqual({
    method: "write",
    writes: [{ type: "insert", collection: "todos", row: { id: "a", title: "one" } }],
  });
  expect(await finish(rows.update({ id: "a", done: true }))).toMatchObject({
    writes: [{ type: "update", row: { id: "a", done: true } }],
  });
  expect(await finish(client.collection(members).delete({ group: "g", user: 1 }))).toMatchObject({
    writes: [{ type: "delete", collection: "members", key: { group: "g", user: 1 } }],
  });
  const together = client.write((writes) => {
    writes.insert(todos, { id: "b", title: "two" });
    writes.update(todos, { id: "a", title: "first" });
    writes.delete(members, { group: "g", user: 1 });
  });
  expect(await finish(together)).toMatchObject({
    writes: [{ type: "insert" }, { type: "update" }, { type: "delete" }],
  });

  const found = rows.get("a");
  await reply(await takeCall("get"), { id: "a", title: "first" });
  expect(await found).toEqual({ id: "a", title: "first" });
  const missing = rows.get("z");
  await reply(await takeCall("get"));
  expect(await missing).toBeUndefined();

  const failed = expect(rows.insert({ id: "a", title: "again" })).rejects.toThrow("no space");
  await refuse(await takeCall("write"), "no space");
  await failed;
  await expect(rows.insert({ id: 1n } as never)).rejects.toThrow("BigInt");
});

describe("observe", () => {
  const one = { id: "a", title: "one" };
  const two = { id: "b", title: "two" };
  const changed = (recordId: string, collection = "todos") => ({
    type: "remoteChanges" as const,
    changes: [{ type: "update" as const, collection, recordId, data: {} }],
  });

  test("gives the rows after each change, and keeps those that are the same", async () => {
    const { client, emit } = await openClient();
    const seen: Todo[][] = [];
    const stop = client.collection(todos).observe((rows) => seen.push(rows));
    await reply(await takeCall("all"), [one, two]);
    expect(seen).toEqual([[one, two]]);

    await emit(changed("a"));
    await reply(await takeCall("all"), [{ ...one, title: "1" }, two]);
    expect(seen[1]).toEqual([{ ...one, title: "1" }, two]);
    expect(seen[1]![1]).toBe(seen[0]![1]);

    // Nothing new to tell.
    await emit(changed("a"));
    await reply(await takeCall("all"), [{ ...one, title: "1" }, two]);
    await emit(changed("g", "members"));
    expect(sent).toEqual([]);
    expect(seen).toHaveLength(2);

    // Many changes during a read are caught by one more.
    await emit(changed("a"));
    const read = await takeCall("all");
    await emit(changed("a"));
    await emit({ type: "missed" });
    expect(sent).toEqual([]);
    await reply(read, [two]);
    await reply(await takeCall("all"), []);
    expect(seen.slice(2)).toEqual([[two], []]);

    stop();
    await emit(changed("a"));
    expect(sent).toEqual([]);
  });

  test("tells when a read fails, and goes on", async () => {
    const { client, emit } = await openClient();
    const onRows = vi.fn();
    const onError = vi.fn();
    const stop = client.collection(members).observe(onRows, onError);
    client.collection(members).observe(onRows);
    await refuse(await takeCall("all"), "busy");
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("busy"));
    expect(onRows).not.toHaveBeenCalled();
    stop();
    await emit(changed('["g",1]', "members"));
    await reply(await takeCall("all"), [{ group: "g", user: 1 }]);
    expect(onRows).toHaveBeenCalledExactlyOnceWith([{ group: "g", user: 1 }]);
    await emit(changed('["g",1]', "members"));
    await reply(await takeCall("all"), [{ group: "g", user: 1, role: "owner" }]);
    expect(onRows).toHaveBeenLastCalledWith([{ group: "g", user: 1, role: "owner" }]);
  });

  test("follows one row", async () => {
    const { client, emit } = await openClient();
    const seen: (Todo | undefined)[] = [];
    const rows = client.collection(todos);
    const stop = rows.observeRow("a", (row) => seen.push(row));
    await reply(await takeCall("get"));
    await emit(changed("b"));
    expect(sent).toEqual([]);
    await emit(changed("a"));
    await reply(await takeCall("get"), one);
    await emit(changed("a"));
    await reply(await takeCall("get"), one);
    expect(seen).toEqual([undefined, one]);

    // A second one gets the last value at once.
    const stopSecond = rows.observeRow("a", (row) => seen.push(row));
    expect(seen).toEqual([undefined, one, one]);
    stop();
    stopSecond();
    await emit(changed("a"));
    expect(sent).toEqual([]);
  });

  test("follows the pull state", async () => {
    const { client, emit } = await openClient();
    const listener = vi.fn();
    const stop = client.collection(todos).observePullState(listener);
    const state = { ...pullState, hasRemoteData: true, pulled: 2, total: 3, caughtUp: true };
    await emit({ type: "pullProgress", collection: "todos", state });
    stop();
    await emit({ type: "pullProgress", collection: "todos", state: pullState });
    expect(listener.mock.calls.map(([value]) => value)).toEqual([
      {
        available: false,
        hasRemoteData: undefined,
        caughtUp: false,
        progress: { pulled: 0, total: undefined },
        lastPulledAt: undefined,
      },
      {
        available: false,
        hasRemoteData: true,
        caughtUp: true,
        progress: { pulled: 2, total: 3 },
        lastPulledAt: undefined,
      },
    ]);
  });

  test("follows the writes that wait", async () => {
    const { client, emit } = await openClient();
    const counts: number[] = [];
    const stop = client.observePendingWrites((count) => counts.push(count));
    await reply(await takeCall("pendingCount"), 0);
    await emit({ type: "localChanges", changes: [] });
    await reply(await takeCall("pendingCount"), 1);
    await emit({ type: "writeRejected", writeId: "w", collection: "todos", reason: "no" });
    await reply(await takeCall("pendingCount"), 1);
    await emit({ type: "outboxChanged" });
    await reply(await takeCall("pendingCount"), 0);
    expect(counts).toEqual([0, 1, 0]);
    stop();
  });
});

test("tells the app what happens, but not what only the client uses", async () => {
  const { client, emit } = await openClient();
  const listener = vi.fn();
  const stop = client.subscribe(listener);
  await emit({ type: "synced" });
  await emit({ type: "outboxChanged" });
  await emit({ type: "failed", reason: "offline" });
  stop();
  await emit({ type: "synced" });
  expect(listener.mock.calls).toEqual([
    [{ type: "synced" }],
    [{ type: "failed", reason: "offline" }],
  ]);
});

test("handles refused writes", async () => {
  const { client } = await openClient();
  const rejected = client.rejectedWrites();
  await reply(await takeCall("rejectedIds"), ["w"]);
  expect(await rejected).toEqual(["w"]);
  const discarded = client.discard("w");
  const message = await takeCall("discard");
  expect(message.call).toMatchObject({ writeId: "w" });
  await reply(message);
  await discarded;
  client.retryRejected();
  await takeCall("retryRejected");
  client.pushNow();
  await takeCall("pushNow");
});

describe("syncWhileVisible", () => {
  test("starts now, and follows the app", async () => {
    const { client } = await openClient();
    const stop = client.syncWhileVisible();
    await takeCall("start");
    showApp("inactive");
    showApp("active");
    await settle();
    expect(sent).toEqual([]);
    showApp("background");
    showApp("inactive");
    await takeCall("pause");
    showApp("active");
    await takeCall("start");
    stop();
    await takeCall("pause");
    showApp("active");
    await settle();
    expect(sent).toEqual([]);
  });

  test("waits for the app to be shown", async () => {
    appState.currentState = null;
    const { client } = await openClient();
    const stop = client.syncWhileVisible();
    stop();
    await settle();
    expect(sent).toEqual([]);
  });
});

describe("close", () => {
  test("ends the client once", async () => {
    const { client, emit, open } = await openClient();
    const listener = vi.fn();
    client.subscribe(listener);
    const closed = Promise.all([client.close(), client.close()]);
    await reply(await takeCall("close"));
    await closed;
    await emit({ type: "synced" });
    expect(listener).not.toHaveBeenCalled();
    receive({
      type: "request",
      client: open.client,
      request: 999,
      ask: { kind: "token", server: 0 },
    });
    expect((await take("answer")).error!.message).toContain("closed");
    expect(sent).toEqual([]);
  });

  describe("in development", () => {
    afterEach(() => {
      vi.stubGlobal("__DEV__", false);
      vi.restoreAllMocks();
    });

    test("closes the client that Fast Refresh replaces", async () => {
      vi.stubGlobal("__DEV__", true);
      const warn = vi.spyOn(console, "warn").mockReturnValue();
      const clients: SyncClient[] = [];
      const create = () => {
        clients.push(createSyncClient({ database: "dev.db", collections: [todos] }));
      };
      create();
      await opened();
      expect(warn).not.toHaveBeenCalled();
      create();
      expect(warn).toHaveBeenCalledOnce();
      const rows = clients[1]!.collection(todos).all();
      const close = await takeCall("close");
      expect(sent).toEqual([]);
      await reply(close);
      await opened();
      await reply(await takeCall("all"), []);
      expect(await rows).toEqual([]);

      // A closed file can be opened again.
      const closed = clients[1]!.close();
      await reply(await takeCall("close"));
      await closed;
      create();
      await opened();
      expect(warn).toHaveBeenCalledOnce();
    });
  });
});

test("explains a missing native module", async () => {
  vi.resetModules();
  vi.doMock("react-native", () => ({
    AppState: appState,
    TurboModuleRegistry: { get: () => null },
  }));
  const fresh = await import("../src");
  const client = fresh.createSyncClient({ database: null, collections: [] });
  await expect(client.ready).rejects.toThrow("Expo Go cannot load it");
});

describe("live queries", () => {
  const notes = syncCollection<Todo>("notes", {
    table: { name: "my_notes", booleans: ["done"] },
  });
  const change = (collection: string) => ({
    type: "localChanges" as const,
    changes: [{ type: "update" as const, collection, recordId: "a", data: {} }],
  });

  test("tables, migrations and queries", async () => {
    const tasks = syncCollection<Todo>("tasks", { table: "tasks" });
    const migrations = ["CREATE TABLE tasks (id TEXT PRIMARY KEY)"];
    const { client, open } = await openClient({ collections: [notes, tasks], migrations });
    expect(open).toMatchObject({
      migrations,
      appDatabase: false,
      collections: [
        { name: "notes", table: { name: "my_notes", booleans: ["done"] } },
        { name: "tasks", table: { name: "tasks" } },
      ],
    });
    const rows = client.query<Todo>("SELECT * FROM tasks WHERE id = ?", ["a"]);
    const call = await takeCall("query");
    expect(call.call).toEqual({
      method: "query",
      sql: "SELECT * FROM tasks WHERE id = ?",
      arguments: ["a"],
    });
    await reply(call, [{ id: "a" }]);
    expect(await rows).toEqual([{ id: "a" }]);
    const all = client.query("SELECT 1");
    await reply(await takeCall("query"), []);
    expect(await all).toEqual([]);
    const values = client.queryRows("SELECT 1");
    await reply(await takeCall("queryRows"), [[1]]);
    expect(await values).toEqual([[1]]);
  });

  test("run again after a change to their collections", async () => {
    const { client, emit } = await openClient();
    const seen: unknown[] = [];
    let result: unknown = [{ id: "a" }, { id: "b" }];
    const query = vi.fn<(from: SyncClient) => unknown>(() => result);
    const stop = client.liveQuery({
      collections: [todos],
      query,
      onData: (data) => seen.push(data),
      onError: (error) => seen.push(error.message),
    });
    await settle();
    expect(query).toHaveBeenLastCalledWith(client);
    await emit(change("members"));
    expect(query).toHaveBeenCalledTimes(1);

    // The same result again is no news, and rows that are the same stay the same.
    result = [{ id: "a" }, { id: "b" }];
    await emit(change("todos"));
    expect(seen).toHaveLength(1);
    result = [{ id: "a" }, { id: "c" }];
    await emit(change("todos"));
    expect(seen[1]).toEqual(result);
    expect((seen[1] as object[])[0]).toBe((seen[0] as object[])[0]);
    result = 2;
    await emit({ type: "missed" });
    query.mockRejectedValueOnce(new Error("no such table"));
    await emit(change("todos"));
    expect(seen.slice(2)).toEqual([2, "no such table"]);
    stop();
    await emit(change("todos"));
    expect(query).toHaveBeenCalledTimes(5);

    expect(() => client.liveQuery({ collections: [notes], query, onData() {} })).toThrow(
      '"notes" is not a collection',
    );
    const every = client.liveQuery({ query, onData: () => undefined });
    await settle();
    await emit(change("members"));
    expect(query).toHaveBeenCalledTimes(7);
    every();
  });

  test("compare dates by their time, and never objects of classes", async () => {
    class Entity {
      constructor(readonly id: string) {}
    }
    const { client, emit } = await openClient();
    const seen: unknown[] = [];
    const results = [
      [{ at: new Date(1) }],
      [{ at: new Date(1) }],
      [{ at: new Date(2) }],
      [new Entity("a")],
      [new Entity("a")],
      [Object.assign(Object.create(null) as object, { id: "a" })],
      [Object.assign(Object.create(null) as object, { id: "a" })],
      [new Entity("a")],
    ];
    const stop = client.liveQuery({
      query: () => results.shift(),
      onData: (data) => seen.push(data),
    });
    await settle();
    while (results.length > 0) await emit(change("todos"));
    expect(seen).toHaveLength(6);
    stop();
  });
});

describe("the app's own database", () => {
  const step = (sql: string, returnsRows: boolean) => ({ sql, arguments: ["a"], returnsRows });

  test("runs the engine's statements in its transaction", async () => {
    const log: unknown[] = [];
    const adapter: DatabaseAdapter = {
      transaction: async (work) => {
        log.push("begin");
        await work({
          execute: async (...statement) => void log.push(statement),
          query: async (sql) => {
            if (sql === "bad") throw new Error("syntax error");
            return [[1, null]];
          },
        });
        log.push("commit");
      },
    };
    const { open, ask } = await openClient({ database: adapter });
    expect(open).toMatchObject({ database: null, appDatabase: true, migrations: [] });
    const request = await ask({ kind: "transaction" });
    const first = await take("step");
    expect(first).toEqual({ type: "step", id: first.id, request });
    await reply(first, step("write", false));
    const second = await take("step");
    expect(second.rows).toEqual([]);
    await reply(second, step("read", true));
    const third = await take("step");
    expect(third.rows).toEqual([[1, null]]);
    await reply(third);
    expect(await take("answer")).toEqual({ type: "answer", request });
    expect(log).toEqual(["begin", ["write", ["a"]], "commit"]);

    // The engine hears why a statement failed, and says to roll back.
    const failing = await ask({ kind: "transaction" });
    await reply(await take("step"), step("bad", true));
    const failed = await take("step");
    expect(failed.error).toBe("syntax error");
    await refuse(failed, "ez_sync: rolled back");
    expect(await take("answer")).toMatchObject({
      request: failing,
      error: { message: "ez_sync: rolled back" },
    });
    expect(log).toHaveLength(4);
  });

  test("a client that opens it again closes the one before", async () => {
    vi.stubGlobal("__DEV__", true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const database: DatabaseAdapter = { transaction: async () => undefined };
    await openClient({ database });
    createSyncClient({ database, collections: [todos] });
    await reply(await takeCall("close"));
    await opened();
    expect(warn.mock.calls[0]![0]).toContain("the app's database was opened again");
    warn.mockRestore();
    vi.stubGlobal("__DEV__", false);
  });
});
