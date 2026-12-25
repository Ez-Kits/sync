import { expect, test, vi } from "vite-plus/test";
import { ChangeBus } from "../src/change-bus";
import { BaseSyncHandler } from "../src/sync-handler/base-sync-handler";
import { createTestLocalChangeStore } from "./helpers/local-change-store";

const collection = { name: "todos", adapterConfig: {}, primaryField: "id" };
function fixture(overrides: Record<string, unknown> = {}) {
  const db = {
    insert: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
    get: vi.fn(async (): Promise<{ id: number } | undefined> => ({ id: 1 })),
    getOptional: vi.fn(async (): Promise<{ id: number } | undefined> => ({ id: 1 })),
    getMany: vi.fn(async () => []),
    transaction: vi.fn(async (fn: (tx: any, context: any) => Promise<unknown>) =>
      fn(db, { operations: db, native: undefined, sql: undefined as never }),
    ),
  };
  const checkpointStorage = {
    getCheckpoint: vi.fn(async (_name: string): Promise<unknown> => undefined),
    saveCheckpoint: vi.fn(async () => {}),
  };
  const localChangeStore = createTestLocalChangeStore();
  const config = {
    collections: [collection],
    db,
    changeBus: new ChangeBus<any>(),
    checkpointStorage,
    localChangeStore,
    ...overrides,
  };
  class Harness extends BaseSyncHandler<any, any, any> {
    protected requestPush() {}
    apply(event: any, target?: any) {
      return this.applyAnyCollectionEvent(event, target);
    }
    applyToConfiguredDb(event: any) {
      return this.applyEvent(event.collection, event);
    }
    commit(changes: any[], checkpoint: any) {
      return this.commitPulledChanges(changes, checkpoint, (event, tx) =>
        this.applyAnyCollectionEvent(event, tx),
      );
    }
    resolve(event: any, native?: unknown) {
      return this.resolveRemoteEvent(event, {
        operations: this.config.db,
        native,
        sql: native as never,
      });
    }
    collect(name = "todos") {
      return this.collectPendingPushEvents(name);
    }
    collectAll() {
      return this.collectAllPendingPushEvents(this.config.collections.map(({ name }: any) => name));
    }
    ack(events: any[]) {
      return this.ackPushedEvents(events);
    }
    read() {
      return this.readCheckpointMap();
    }
    save(checkpoints: any) {
      return this.saveCheckpointMap(checkpoints, { transaction: "pull" });
    }
    push(key: string, fn: () => void | Promise<void>, signal?: AbortSignal) {
      return this.enqueuePush(key, fn, signal);
    }
    pull(subscribe: Parameters<BaseSyncHandler<any, any, any>["retryPull"]>[0]) {
      return this.retryPull(subscribe);
    }
  }
  return { handler: new Harness(config as never), db, checkpointStorage, localChangeStore };
}

test("base handler applies deletes, upserts existing and absent rows, and inserts without keys", async () => {
  const { handler, db } = fixture();
  await handler.apply({ type: "delete", collection: "todos", id: 1 });
  expect(db.delete).toHaveBeenCalledWith("todos", 1);
  await handler.apply({ type: "update", collection: "todos", data: { id: 1, title: "changed" } });
  expect(db.update).toHaveBeenCalledOnce();
  db.getOptional.mockResolvedValueOnce(undefined);
  await handler.apply({ type: "create", collection: "todos", data: { id: 2 } });
  expect(db.insert).toHaveBeenCalledWith("todos", { id: 2 });
  await handler.apply({ type: "create", collection: "todos", data: { title: "no id" } });
  expect(db.insert).toHaveBeenCalledWith("todos", { title: "no id" });
  await handler.apply({ type: "create", collection: "missing", data: { id: 3 } });
  expect(db.insert).toHaveBeenCalledTimes(2);
});

test("base handler applies to the configured db and commits a pull without options", async () => {
  const { handler, db, checkpointStorage } = fixture();
  await handler.applyToConfiguredDb({ type: "delete", collection: "todos", id: 1 });
  expect(db.delete).toHaveBeenCalledWith("todos", 1);
  const changes = [{ type: "update", collection: "todos", data: { id: 1, title: "pulled" } }];
  await expect(handler.commit(changes, { todos: 5 })).resolves.toBe(false);
  expect(db.update).toHaveBeenCalledWith("todos", { id: 1, title: "pulled" });
  expect(checkpointStorage.saveCheckpoint).toHaveBeenCalled();
});

test("base handler propagates fallback reads and inserts only for an explicit absent result", async () => {
  const { handler, db } = fixture();
  db.getOptional = undefined as never;
  db.get.mockRejectedValueOnce(new Error("read failed"));
  await expect(
    handler.apply({ type: "update", collection: "todos", data: { id: 4 } }),
  ).rejects.toThrow("read failed");
  expect(db.insert).not.toHaveBeenCalled();
  db.get.mockResolvedValueOnce(undefined);
  await handler.apply({ type: "update", collection: "todos", data: { id: 4 } });
  expect(db.insert).toHaveBeenCalledWith("todos", { id: 4 });
  await handler.apply({ type: "update", collection: "todos", data: { title: "no id" } });
  expect(db.insert).toHaveBeenCalledTimes(2);
  db.get.mockResolvedValueOnce({ id: 8 });
  await handler.apply({ type: "update", collection: "todos", data: { id: 8, title: "exists" } });
  expect(db.update).toHaveBeenCalledWith("todos", { id: 8, title: "exists" });
});

test("base handler maps pending events and removes them on acknowledgement", async () => {
  const { handler, localChangeStore } = fixture();
  await localChangeStore.appendEvents([
    { id: "c", type: "create", collection: "todos", recordId: "1", data: { id: 1 }, createdAt: 1 },
    { id: "d", type: "delete", collection: "todos", data: null, recordId: "2", createdAt: 2 },
  ]);
  expect(await handler.collect()).toEqual([
    { type: "create", collection: "todos", data: { id: 1 }, eventId: "c" },
    { type: "delete", collection: "todos", id: 2, deletedAt: 2, eventId: "d" },
  ]);
  expect((await handler.collectAll()).length).toBe(2);
  await handler.ack([{ type: "create", collection: "todos", data: { id: 1 }, eventId: "c" }]);
  expect(await localChangeStore.getPendingEvents()).toHaveLength(1);
  await handler.ack([{ type: "delete", collection: "todos", id: 2, eventId: "d" }]);
  expect(await localChangeStore.getPendingEvents()).toHaveLength(0);
});

test("pending deletes push the id with the type it was written with", async () => {
  const { handler, localChangeStore } = fixture();
  await localChangeStore.appendEvents([
    {
      id: "s",
      type: "delete",
      collection: "todos",
      data: { id: "123" },
      recordId: "123",
      createdAt: 1,
    },
    { id: "n", type: "delete", collection: "todos", data: { id: 5 }, recordId: "5", createdAt: 2 },
  ]);
  expect((await handler.collect()).map((event: any) => event.id)).toEqual(["123", 5]);
});

test("acknowledging one of several changes keeps the later ones pending", async () => {
  const { handler, localChangeStore } = fixture();
  await localChangeStore.appendEvents([
    {
      id: "old",
      type: "create",
      collection: "todos",
      recordId: "1",
      data: { id: 1 },
      createdAt: 1,
    },
    { id: "new", type: "delete", collection: "todos", data: null, recordId: "1", createdAt: 2 },
  ]);
  await handler.ack([{ type: "create", collection: "todos", data: { id: 1 }, eventId: "old" }]);
  expect(await localChangeStore.getPendingEvents()).toHaveLength(1);
});

test("conflict resolution ignores clean rows and supports local, remote, merged and delete decisions", async () => {
  const { handler, localChangeStore, db } = fixture({ resolveConflict: vi.fn(() => "local") });
  const update = { type: "update", collection: "todos", data: { id: 1, title: "remote" } };
  expect(await handler.resolve(update)).toEqual({ event: update, needsPush: false });
  await localChangeStore.appendEvents([
    { id: "pending-2", type: "update", collection: "todos", recordId: "1", data: {}, createdAt: 1 },
  ]);
  expect(await handler.resolve(update)).toEqual({ needsPush: false });
  const remoteResolver = vi.fn(() => "remote");
  const remote = fixture({ resolveConflict: remoteResolver });
  await remote.localChangeStore.appendEvents([
    { id: "pending-3", type: "update", collection: "todos", recordId: "1", data: {}, createdAt: 1 },
  ]);
  expect(await remote.handler.resolve(update)).toEqual({ event: update, needsPush: false });
  const merge = fixture({
    resolveConflict: () => ({ data: { id: 1, title: "merged" } }),
  });
  await merge.localChangeStore.appendEvents([
    { id: "pending-4", type: "update", collection: "todos", recordId: "1", data: {}, createdAt: 1 },
  ]);
  expect(await merge.handler.resolve(update)).toEqual({
    event: { ...update, data: { id: 1, title: "merged" } },
    needsPush: true,
  });
  const deleteEvent = { type: "delete", collection: "todos", id: 1 };
  expect(await merge.handler.resolve(deleteEvent)).toEqual({
    event: { type: "create", collection: "todos", data: { id: 1, title: "merged" } },
    needsPush: true,
  });
  // Each merge replaced the pending writes, so only the last merged event is left.
  expect(await merge.localChangeStore.getPendingEvents()).toEqual([
    expect.objectContaining({ type: "create", recordId: "1", data: { id: 1, title: "merged" } }),
  ]);
  db.getOptional.mockRejectedValueOnce(new Error("read unavailable"));
  await localChangeStore.appendEvents([
    { id: "pending-5", type: "update", collection: "todos", recordId: "1", data: {}, createdAt: 2 },
  ]);
  await expect(handler.resolve(update)).rejects.toThrow("read unavailable");
});

test("conflict resolution considers pending outbox writes and checkpoints only defined entries", async () => {
  const { handler, localChangeStore, checkpointStorage } = fixture({
    resolveConflict: ({ local }: any) => (local ? "local" : "remote"),
  });
  await localChangeStore.appendEvents([
    { id: "e", type: "update", collection: "todos", recordId: "5", data: {}, createdAt: 1 },
  ]);
  const event = { type: "update", collection: "todos", data: { id: 5 } };
  expect(await handler.resolve(event)).toEqual({ needsPush: false });
  await localChangeStore.appendEvents([
    {
      id: "pending-6",
      type: "update",
      collection: "todos",
      recordId: "not-numeric",
      data: {},
      createdAt: 1,
    },
  ]);
  await handler.resolve({
    type: "update",
    collection: "todos",
    data: { id: "not-numeric" },
  } as never);
  checkpointStorage.getCheckpoint.mockResolvedValueOnce("cp");
  expect(await handler.read()).toEqual({ todos: "cp" });
  await handler.save({ todos: "next" });
  await handler.save({});
  expect(checkpointStorage.saveCheckpoint).toHaveBeenCalledTimes(1);
});

test("push queue serializes calls, retries indefinitely with capped delays, and stops on abort", async () => {
  vi.useFakeTimers();
  try {
    const errors: unknown[] = [];
    const success = vi.fn();
    const { handler } = fixture({
      onSyncError: (e: unknown) => errors.push(e),
      onSyncSuccess: success,
    });
    const push = vi.fn().mockRejectedValueOnce(new Error("temporary")).mockResolvedValue(undefined);
    const first = handler.push("same", push);
    const second = handler.push("same", vi.fn());
    await vi.runAllTimersAsync();
    await Promise.all([first, second]);
    expect(push).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(1);
    expect(success).toHaveBeenCalledTimes(2);
    const fail = vi.fn().mockRejectedValue(new Error("permanent"));
    const controller = new AbortController();
    const final = handler.push("fail", fail, controller.signal);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fail).toHaveBeenCalledTimes(6);
    controller.abort();
    await final;
  } finally {
    vi.useRealTimers();
  }
});

test("missing conflict resolver and recovered push queue both use their fallbacks", async () => {
  vi.useFakeTimers();
  try {
    const { handler, localChangeStore } = fixture();
    const event = { type: "update", collection: "todos", data: { id: 1 } };
    expect(await handler.resolve(event)).toEqual({ event, needsPush: false });
    // Without a resolver, a record with pending local writes keeps its local state.
    await localChangeStore.appendEvents([
      {
        id: "pending-7",
        type: "update",
        collection: "todos",
        recordId: "1",
        data: {},
        createdAt: 1,
      },
    ]);
    expect(await handler.resolve(event)).toEqual({ needsPush: false });
    const controller = new AbortController();
    const first = handler.push(
      "recover",
      () => Promise.reject(new Error("prior failure")),
      controller.signal,
    );
    await vi.advanceTimersByTimeAsync(250);
    controller.abort();
    await first;
    const next = handler.push("recover", vi.fn());
    await vi.runAllTimersAsync();
    await next;
    (handler as any).pushQueues.set(
      "rejected",
      Promise.reject(new Error("unexpected prior rejection")),
    );
    const recovered = handler.push("rejected", vi.fn());
    await vi.runAllTimersAsync();
    await recovered;
  } finally {
    vi.useRealTimers();
  }
});

test("conflict resolver falls back to get and missing primary-field metadata uses id", async () => {
  const noOptional = fixture({
    collections: [{ ...collection, primaryField: undefined }],
    resolveConflict: vi.fn(() => "remote"),
  });
  noOptional.db.getOptional = undefined as never;
  await noOptional.localChangeStore.appendEvents([
    { id: "pending-8", type: "update", collection: "todos", recordId: "1", data: {}, createdAt: 1 },
  ]);
  expect(
    await noOptional.handler.resolve({ type: "update", collection: "todos", data: { id: 1 } }),
  ).toBeTruthy();
  expect(noOptional.db.get).toHaveBeenCalledWith("todos", 1);
});

test("push queue stops without retrying when aborted during a failed push", async () => {
  const errors: unknown[] = [];
  const { handler } = fixture({ onSyncError: (e: unknown) => errors.push(e) });
  const abortedDuringPush = new AbortController();
  const push = vi.fn(async () => {
    abortedDuringPush.abort();
    throw new Error("push failed after abort");
  });
  await handler.push("aborted-push", push, abortedDuringPush.signal);
  expect(push).toHaveBeenCalledOnce();
  expect(errors).toEqual([]);

  const abortedByErrorHandler = new AbortController();
  const { handler: other } = fixture({ onSyncError: () => abortedByErrorHandler.abort() });
  const failing = vi.fn(async () => {
    throw new Error("push failed");
  });
  await other.push("aborted-retry", failing, abortedByErrorHandler.signal);
  expect(failing).toHaveBeenCalledOnce();
});

test("pull retries coalesce repeated errors and skip reconnects while still connecting", async () => {
  vi.useFakeTimers();
  try {
    const errors: unknown[] = [];
    const { handler } = fixture({ onSyncError: (e: unknown) => errors.push(e) });
    let finishFirstConnect!: () => void;
    const subscribe = vi
      .fn()
      .mockImplementationOnce(async (onError: (error: unknown) => void) => {
        onError(new Error("first"));
        onError(new Error("second"));
        await new Promise<void>((resolve) => {
          finishFirstConnect = resolve;
        });
      })
      .mockImplementation(async () => {});
    const stop = handler.pull(subscribe);

    await vi.advanceTimersByTimeAsync(250);
    expect(errors).toHaveLength(2);
    expect(subscribe).toHaveBeenCalledOnce();

    finishFirstConnect();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(subscribe).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("pull reconnects a stream that failed while connecting and ignores its later errors", async () => {
  vi.useFakeTimers();
  try {
    const errors: unknown[] = [];
    const { handler } = fixture({ onSyncError: (e: unknown) => errors.push(e) });
    const streams: Array<{ onError: (error: unknown) => void; isActive: () => boolean }> = [];
    const cleanups = [vi.fn(), vi.fn()];
    let finishFirstConnect!: () => void;
    const subscribe = vi
      .fn()
      .mockImplementationOnce(async (onError: any, isActive: any) => {
        streams.push({ onError, isActive });
        onError(new Error("failed while connecting"));
        await new Promise<void>((resolve) => (finishFirstConnect = resolve));
        return cleanups[0];
      })
      .mockImplementation(async (onError: any, isActive: any) => {
        streams.push({ onError, isActive });
        return cleanups[1];
      });
    const stop = handler.pull(subscribe);

    // The retry fires while the first stream is still connecting and is skipped.
    await vi.advanceTimersByTimeAsync(250);
    expect(subscribe).toHaveBeenCalledOnce();
    finishFirstConnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(cleanups[0]).toHaveBeenCalledOnce();
    expect(streams[0]!.isActive()).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(streams[1]!.isActive()).toBe(true);

    // A late error of the replaced stream is reported but leaves the new one running.
    streams[0]!.onError(new Error("late"));
    expect(errors).toHaveLength(2);
    expect(cleanups[1]).not.toHaveBeenCalled();
    expect(streams[1]!.isActive()).toBe(true);

    stop();
    expect(cleanups[1]).toHaveBeenCalledOnce();
    expect(streams[1]!.isActive()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
