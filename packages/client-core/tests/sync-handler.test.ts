import { expect, test, vi } from "vite-plus/test";
import { LeaderChangedError } from "../src/db-storage/errors";
import { PushConflictError, PushRejectedError } from "../src/sync-handler";
import { SyncHandler } from "../src/sync-handler/sync-handler";
import { fixture, settle, tick } from "./helpers/sync-fixture";

const stored = (id: string, recordId = "1", collection = "todos") => ({
  id,
  type: "update" as const,
  collection,
  recordId,
  data: { id: Number(recordId), title: id },
  createdAt: 1,
});
const create = (data: Record<string, unknown>, collection = "todos") => ({
  type: "create" as const,
  collection,
  data,
});
const own = (name: string, syncAdapter: unknown) => ({
  name,
  adapterConfig: {},
  primaryField: "id",
  syncAdapter,
});
const acknowledging = () => ({
  push: vi.fn(async ({ events, commitChanges }: any) => commitChanges({ events })),
  pull: vi.fn(),
});

test("the client-level adapter pushes only what it syncs; a collection's own adapter its own", async () => {
  const global = { ...acknowledging(), collections: ["todos", "notes"] };
  const notes = acknowledging();
  const f = fixture("global", {
    syncAdapter: global,
    collections: [own("todos", undefined), own("notes", notes), own("other", undefined)],
  });
  await f.writeLocally(stored("e1", "1"));
  await f.writeLocally(stored("e2", "2", "notes"));
  await f.writeLocally(stored("e3", "3", "other"));

  // Only collections with an adapter of their own start on their own.
  f.handler.startCollectionSync("todos");
  f.handler.startCollectionSync("missing");
  await settle();
  expect(global.push).not.toHaveBeenCalled();
  f.handler.startCollectionSync("notes");
  await vi.waitFor(() => expect(notes.push).toHaveBeenCalledOnce());
  expect(notes.push.mock.calls[0]![0].events.map((e: any) => e.eventId)).toEqual(["e2"]);
  f.handler.stopCollectionSync("notes");

  f.handler.startAll();
  await vi.waitFor(() => expect(global.push).toHaveBeenCalledOnce());
  expect(global.push.mock.calls[0]![0].events.map((e: any) => e.eventId)).toEqual(["e1"]);
  expect(global.pull).toHaveBeenCalledOnce();
  expect(notes.pull).toHaveBeenCalledTimes(2);
  expect((await f.store.getPendingEvents()).map(({ id }) => id)).toEqual(["e3"]);
  f.dispose();
});

test("a local write is pushed by a started handler, and another tab's when announced", async () => {
  const f = fixture("global");
  await f.start();
  await settle();
  await f.writeLocally(stored("e1"));
  f.changeBus.publishLocal({ type: "update", collection: "todos", data: { id: 1 } } as never);
  await vi.waitFor(() => expect(f.pushed).toHaveLength(1));
  await f.writeLocally(stored("e2"));
  f.handler.notifyOutboxChanged();
  await vi.waitFor(() => expect(f.pushed).toHaveLength(2));
  expect(f.pushed.flat().map((event) => event.eventId)).toEqual(["e1", "e2"]);
  f.dispose();
});

test("a push finishes only after its acknowledgement, so the next push never re-sends", async () => {
  const f = fixture("global");
  // Acknowledges without awaiting: the push still waits for it.
  f.adapter.push.mockImplementation(async ({ events, commitChanges }: any) => {
    f.pushed.push(events);
    void commitChanges({ events });
  });
  const transaction = f.db.transaction.getMockImplementation()!;
  let release!: () => void;
  let started = 0;
  f.db.transaction.mockImplementation(async (fn) => {
    started += 1;
    await new Promise<void>((resolve) => (release = resolve));
    return transaction(fn);
  });
  await f.writeLocally(stored("e1"));
  await f.start();
  await vi.waitFor(() => expect(started).toBe(1));

  await f.writeLocally(stored("e2"));
  f.notifyOutboxChanged();
  await f.writeLocally(stored("e3"));
  f.notifyOutboxChanged();
  await settle();
  expect(f.pushed.map((events) => events.map((event: any) => event.eventId))).toEqual([["e1"]]);

  release();
  await vi.waitFor(() => expect(started).toBe(2));
  release();
  await vi.waitFor(async () => expect(await f.store.getPendingEvents()).toEqual([]));
  expect(f.pushed.flat().map((event) => event.eventId)).toEqual(["e1", "e2", "e3"]);
  expect(f.onSyncError).not.toHaveBeenCalled();
  f.dispose();
});

for (const awaited of [false, true]) {
  test(`a failed acknowledgement ${awaited ? "the adapter awaits" : "nobody awaits"} fails the push, which is retried`, async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const f = fixture("collection");
      f.adapter.push.mockImplementation(async ({ events, commitChanges }: any) => {
        f.pushed.push(events);
        if (awaited) await commitChanges({ events });
        else void commitChanges({ events });
      });
      const failure = new Error("ack failed");
      f.db.transaction.mockRejectedValueOnce(failure);
      await f.writeLocally(stored("e1"));
      await f.start();
      await vi.waitFor(() => expect(f.onSyncError).toHaveBeenCalledWith(failure));
      // Still in the outbox, so the retry sends it again and then acknowledges it.
      await vi.waitFor(async () => expect(await f.store.getPendingEvents()).toEqual([]));
      expect(f.pushed).toHaveLength(2);
      expect(f.onSyncError).toHaveBeenCalledOnce();
      f.dispose();
      await tick();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
}

test("a push the adapter fails is retried with the error reported as it was thrown", async () => {
  const f = fixture("global");
  const offline = new Error("offline");
  f.adapter.push.mockRejectedValueOnce(offline);
  await f.writeLocally(stored("e1"));
  await f.start();
  await vi.waitFor(() => expect(f.onSyncError).toHaveBeenCalledWith(offline));
  await vi.waitFor(async () => expect(await f.store.getPendingEvents()).toEqual([]));
  f.dispose();
});

test("a refused write is parked with its error, and discarded through the core", async () => {
  const onPushRejected = vi.fn();
  const f = fixture("global", { onPushRejected });
  const refusal = new PushRejectedError("denied");
  f.adapter.push.mockRejectedValue(refusal);
  await f.writeLocally(stored("e1"));
  await f.writeLocally(stored("e2", "2"));
  await f.start();
  await vi.waitFor(() => expect(onPushRejected).toHaveBeenCalledTimes(2));
  const [first] = onPushRejected.mock.calls[0]!;
  expect(first).toMatchObject({ event: { eventId: "e1" } });
  expect(first.error).toBe(refusal);
  expect(f.handler.parkedEventIds()).toEqual(["e1", "e2"]);

  await first.discard();
  expect((await f.store.getPendingEvents()).map(({ id }) => id)).toEqual(["e2"]);
  // No longer parked: nothing to do.
  await first.discard();

  // A discard that fails keeps the event, with the database's own error.
  const [second] = onPushRejected.mock.calls[1]!;
  const failure = new Error("disk full");
  f.db.transaction.mockRejectedValueOnce(failure);
  await expect(second.discard()).rejects.toBe(failure);
  expect((await f.store.getPendingEvents()).map(({ id }) => id)).toEqual(["e2"]);

  f.handler.retryRejectedPushes();
  await vi.waitFor(() => expect(f.adapter.push).toHaveBeenCalledTimes(4));
  f.dispose();
  // The context no longer leads: the event stays for the next leader.
  await expect(second.discard()).rejects.toBeInstanceOf(LeaderChangedError);
});

test("a discard in a context that lost leadership keeps the event", async () => {
  const onPushRejected = vi.fn();
  let leader = true;
  const f = fixture("global", { onPushRejected, canCommit: () => leader });
  f.adapter.push.mockRejectedValue(new PushRejectedError());
  await f.writeLocally(stored("e1"));
  await f.start();
  await vi.waitFor(() => expect(onPushRejected).toHaveBeenCalledOnce());
  leader = false;
  await expect(onPushRejected.mock.calls[0]![0].discard()).rejects.toThrow(LeaderChangedError);
  expect(await f.store.getPendingEvents()).toHaveLength(1);
  f.dispose();
});

test("a handler that lost leadership neither applies pulls nor acknowledges pushes", async () => {
  let leader = true;
  const f = fixture("collection", { canCommit: () => leader });
  await f.start();
  await vi.waitFor(() => expect(f.streams).toHaveLength(1));
  const stream = f.streams[0]!.options;
  stream.commitChanges({ changes: [create({ id: 1, title: "a" })], checkpoint: { todos: "c1" } });
  await vi.waitFor(() => expect(f.onRemoteChangesCommitted).toHaveBeenCalledOnce());

  leader = false;
  stream.commitChanges({ changes: [create({ id: 2, title: "b" })], checkpoint: { todos: "c2" } });
  await f.writeLocally(stored("e1", "3"));
  f.notifyOutboxChanged();
  await vi.waitFor(() => expect(f.adapter.push).toHaveBeenCalled());
  await settle();
  expect(f.db.insert).toHaveBeenCalledOnce();
  expect(await f.checkpoint()).toBe("c1");
  expect(await f.store.getPendingEvents()).toHaveLength(1);
  f.dispose();
});

test("pulled values JSON cannot hold reach the database and the app as delivered", async () => {
  const resolveConflict = vi.fn(() => "remote" as const);
  const f = fixture("global", { resolveConflict });
  const at = new Date(5);
  const localAt = new Date(7);
  f.rows.set("2", { id: 2, title: "local", at: localAt } as never);
  await f.writeLocally({ ...stored("e1", "2"), data: { id: 2, title: "local" } });
  f.rows.set("2", { id: 2, title: "local", at: localAt } as never);
  f.holdPushes();
  await f.start();
  await vi.waitFor(() => expect(f.streams).toHaveLength(1));
  f.streams[0]!.options.commitChanges({
    changes: [create({ id: 1, title: "a", at }), create({ id: 2, title: "remote", at })],
    checkpoint: {},
  });
  await vi.waitFor(() => expect(f.rows.get("2")?.title).toBe("remote"));
  expect((f.rows.get("1") as any).at).toBe(at);
  expect((f.rows.get("2") as any).at).toBe(at);
  expect(f.published.at(-1)![0].data.at).toBe(at);
  // The resolver sees both sides as they were.
  const [{ remote, local }] = resolveConflict.mock.calls[0]! as any;
  expect(remote.data.at).toBe(at);
  expect(local.at).toBe(localAt);
  f.dispose();
});

test("a pulled value is put back only while its record is among the last ones kept", async () => {
  const kept = SyncHandler.keptOriginals;
  SyncHandler.keptOriginals = 1;
  try {
    const f = fixture("global");
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    const at = new Date(5);
    f.streams[0]!.options.commitChanges({
      changes: [create({ id: 1, at }), create({ id: 2, at }), create({ id: 2, at })],
      checkpoint: {},
    });
    await vi.waitFor(() => expect(f.rows.size).toBe(2));
    expect((f.rows.get("1") as any).at).toBe(at.toJSON());
    expect((f.rows.get("2") as any).at).toBe(at);
    f.dispose();
  } finally {
    SyncHandler.keptOriginals = kept;
  }
});

test("changes to collections the client does not have, and deletes, pass through untouched", async () => {
  const f = fixture("global");
  f.rows.set("1", { id: 1, title: "a" });
  await f.start();
  await vi.waitFor(() => expect(f.streams).toHaveLength(1));
  f.streams[0]!.options.commitChanges({
    changes: [
      create({ id: 9 }, "ghost"),
      { type: "delete", collection: "ghost", id: 9 },
      { type: "delete", collection: "todos", id: 1 },
    ],
    checkpoint: {},
  });
  await vi.waitFor(() => expect(f.rows.size).toBe(0));
  expect(f.db.insert).not.toHaveBeenCalled();
  expect(f.db.delete).toHaveBeenCalledExactlyOnceWith("todos", 1);
  f.dispose();
});

test("an adapter without getOptional is read with get", async () => {
  const f = fixture("global");
  (f.db as { getOptional?: unknown }).getOptional = undefined;
  f.rows.set("1", { id: 1, title: "a" });
  await f.start();
  await vi.waitFor(() => expect(f.streams).toHaveLength(1));
  f.streams[0]!.options.commitChanges({
    changes: [{ type: "update", collection: "todos", data: { id: 1, title: "b" } }],
    checkpoint: {},
  });
  await vi.waitFor(() => expect(f.rows.get("1")?.title).toBe("b"));
  expect(f.db.get).toHaveBeenCalledWith("todos", 1);
  expect(f.db.update).toHaveBeenCalledOnce();
  f.dispose();
});

test("a pushed conflict is decided with the server's rows as delivered", async () => {
  const resolveConflict = vi.fn(() => "remote" as const);
  const f = fixture("global", { resolveConflict });
  Object.assign(f.adapter, { revisionedCollections: ["todos"] });
  const at = new Date(5);
  f.adapter.push.mockRejectedValueOnce(
    new PushConflictError([{ type: "update", collection: "todos", data: { id: 1, at }, rev: 3 }]),
  );
  await f.writeLocally(stored("e1"));
  await f.start();
  await vi.waitFor(() => expect(resolveConflict).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect((f.rows.get("1") as any)?.at).toBe(at));
  f.dispose();
});

test("a pull stream's errors, signals and cleanup reach the core", async () => {
  const onPullState = vi.fn();
  const f = fixture("global", { onPullState });
  const failure = new Error("listener failed");
  let cleanups = 0;
  f.adapter.pull.mockImplementation((async (options: any) => {
    f.streams.push({ options, cleanup: vi.fn() });
    // The second stream returns no cleanup.
    return f.streams.length === 1 ? () => (cleanups += 1) : undefined;
  }) as never);
  await f.start();
  await vi.waitFor(() => expect(f.streams).toHaveLength(1));
  const first = f.streams[0]!.options;
  first.onCount({ collection: "todos", total: 3 });
  first.commitChanges({ changes: [create({ id: 1 })], checkpoint: { todos: "c1" }, preview: true });
  first.onPreviewed({ collection: "todos", hasData: true });
  first.onCaughtUp(["todos"]);
  await vi.waitFor(() =>
    expect(onPullState).toHaveBeenCalledWith(
      "todos",
      expect.objectContaining({ type: "caughtUp" }),
    ),
  );
  expect(onPullState).toHaveBeenCalledWith("todos", { type: "count", total: 3 });
  expect(onPullState).toHaveBeenCalledWith("todos", { type: "previewed", hasData: true });

  first.onError(failure);
  await vi.waitFor(() => expect(f.onSyncError).toHaveBeenCalledWith(failure));
  expect(cleanups).toBe(1);
  await vi.waitFor(() => expect(f.streams).toHaveLength(2));
  expect(f.streams[1]!.options.checkpoint).toEqual({ todos: "c1" });
  f.streams[1]!.options.onCaughtUp();
  f.stop();
  f.dispose();
});

test("a disposed handler does nothing", async () => {
  const f = fixture("collection");
  await f.ready;
  const { handler } = f;
  handler.dispose();
  handler.dispose();
  handler.startAll();
  handler.startCollectionSync("todos");
  handler.stopCollectionSync("todos");
  handler.stopAll();
  handler.retryRejectedPushes();
  handler.notifyOutboxChanged();
  expect(handler.parkedEventIds()).toEqual([]);
  f.changeBus.publishLocal({ type: "update", collection: "todos", data: { id: 1 } } as never);
  await settle();
  expect(f.adapter.pull).not.toHaveBeenCalled();
});
