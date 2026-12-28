import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createSyncClient, durableObject, type SyncClient, syncCollection } from "../src";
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
const members = syncCollection<Member>("members", ["group", "user"]);

async function openClient(config: Partial<Parameters<typeof createSyncClient>[0]> = {}) {
  const client = createSyncClient({ database: null, collections: [todos, members], ...config });
  return { client, ...(await opened()) };
}

test("opens a client with its collections and servers", async () => {
  const client = createSyncClient({
    database: "app.db",
    collections: [todos, members, syncCollection<{ code: string }>("tags", "code")],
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
