import { afterEach, expect, test, vi } from "vite-plus/test";
import { ChangeBus } from "../src/change-bus";
import { LeaderUnavailableError } from "../src/db-storage";
import { createSyncClient } from "../src/sync-client/create-sync-client";
import { SyncClientImpl } from "../src/sync-client/sync-client";
import { PushRejectedError } from "../src/sync-handler";
import { syncChannelName } from "../src/sync-client/tab-channel";
import {
  atomicMemoryStore,
  clientConfig,
  collection,
  createEngine,
  fakeDBStorage,
  makeDb,
  settle,
  storageGroup,
  tick,
} from "./helpers/storage";
import { FakeBroadcastChannel, installTabs } from "./helpers/tabs";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function recordingAdapter() {
  let commitPull: ((options: any) => void) | undefined;
  const adapter = {
    push: vi.fn(async ({ events, commitChanges }: any) => commitChanges({ events })),
    pull: vi.fn((options: any) => {
      commitPull = options.commitChanges;
      return () => {};
    }),
    commitPull: (options: any) => commitPull!(options),
  };
  return adapter;
}

function client(dbAdapter: unknown, extra: Record<string, unknown> = {}) {
  return new SyncClientImpl(clientConfig(dbAdapter, extra), new ChangeBus<any>() as never);
}

/** Tabs whose adapters share one database (rows + outbox), as the leader worker provides. */
function tabs() {
  installTabs();
  const rows = createEngine();
  const store = atomicMemoryStore();
  const group = storageGroup(store);
  return { rows, store, group, adapter: () => makeDb(rows, store, group.join()) };
}

test("factory creates a client, subscribe overloads filter streams, and live queries rerun on changes", async () => {
  const db = makeDb();
  const syncClient = createSyncClient(clientConfig(db) as never);
  const all = vi.fn();
  const remote = vi.fn();
  const single = vi.fn();
  const several = vi.fn();
  const stopAll = syncClient.subscribe(all);
  syncClient.subscribe(remote, { stream: "remote" });
  syncClient.subscribe("todos" as never, single as never);
  syncClient.subscribe(["todos"] as never, several as never, { stream: "local" });
  const data = vi.fn();
  let runs = 0;
  const query = vi.fn(async () => [(runs += 1)]);
  syncClient.liveQuery({ query, onData: data } as never);
  await tick();
  await syncClient.collections.todos.insert({ id: "1" } as never);
  await tick();
  expect(data).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenCalledWith(db.queryBuilder, db.querySchema);
  expect(all).toHaveBeenCalledTimes(1);
  expect(single).toHaveBeenCalledTimes(1);
  expect(several).toHaveBeenCalledTimes(1);
  expect(remote).not.toHaveBeenCalled();
  (syncClient as any).changeBus.publishRemote({ type: "delete", collection: "todos", id: "1" });
  await tick();
  expect(remote).toHaveBeenCalledOnce();
  stopAll();
  await syncClient.dispose();
});

test("status and role observers are isolated and receive the current state", async () => {
  vi.stubGlobal("navigator", undefined);
  vi.stubGlobal("addEventListener", undefined);
  vi.stubGlobal("removeEventListener", undefined);
  const good = vi.fn();
  const statuses = vi.fn(() => {
    throw new Error("observer failed");
  });
  const syncClient = client(makeDb(), { onSyncStatus: statuses });
  const unsubscribe = syncClient.subscribeStatus(() => {
    throw new Error("listener failed");
  });
  syncClient.subscribeStatus(good);
  const roles = vi.fn();
  syncClient.subscribeRole(() => {
    throw new Error("role listener failed");
  });
  const unsubscribeRole = syncClient.subscribeRole(roles);
  syncClient.startSync();
  await tick();
  syncClient.startSync();
  expect(statuses).toHaveBeenCalled();
  expect(good.mock.calls.map(([event]) => event.status)).toContain("syncing");
  expect(roles.mock.calls.map(([role]) => role)).toEqual(["follower", "leader"]);
  unsubscribe();
  unsubscribeRole();
  await syncClient.dispose();
});

test("sync client maps handler success and failures into public status callbacks", async () => {
  const db = makeDb();
  const adapter = recordingAdapter();
  const syncClient = client(db, {
    collections: [{ ...collection, syncAdapter: adapter }],
  });
  const statuses: string[] = [];
  syncClient.subscribeStatus((event) => statuses.push(event.status));
  syncClient.startSync();
  await settle();
  adapter.commitPull({ changes: [], checkpoint: {} });
  await tick();
  expect(statuses).toContain("syncing");
  db.transaction.mockRejectedValueOnce(new Error("commit failed"));
  adapter.commitPull({
    changes: [{ type: "create", collection: "todos", data: { id: 1 } }],
    checkpoint: {},
  });
  await settle();
  expect(statuses).toContain("error");
  await syncClient.dispose();
});

test("sync client parks rejected pushes until retried or discarded, isolating its observer", async () => {
  const db = makeDb();
  const rejection = new PushRejectedError("permission-denied");
  const adapter = recordingAdapter();
  let allowed = new Set(["allowed"]);
  adapter.push.mockImplementation(async ({ events, commitChanges }: any) => {
    if (events.some((event: any) => !allowed.has(event.data.id))) throw rejection;
    await commitChanges({ events });
  });
  const onPushRejected = vi.fn((_rejection: any) => {
    throw new Error("observer failed");
  });
  const syncClient = client(db, { syncAdapter: adapter, onPushRejected });
  const statuses: unknown[] = [];
  syncClient.subscribeStatus((event) => statuses.push(event.error ?? event.status));
  syncClient.retryRejectedPushes();
  syncClient.startSync();
  await settle();
  await syncClient.collections.todos.insert({ id: "denied" } as never);
  await syncClient.collections.todos.insert({ id: "allowed" } as never);
  await syncClient.collections.todos.insert({ id: "later" } as never);
  await vi.waitFor(() => expect(onPushRejected).toHaveBeenCalledTimes(2));
  expect(onPushRejected.mock.calls.map(([{ event }]) => event.data.id)).toEqual([
    "denied",
    "later",
  ]);
  expect(onPushRejected).toHaveBeenCalledWith({
    event: expect.objectContaining({ type: "create", data: { id: "denied" } }),
    error: rejection,
    discard: expect.any(Function),
  });
  expect(statuses).toContain(rejection);
  const pending = async () =>
    (await db.localChangeStore.getPendingEvents()).map(({ data }: any) => data.id);
  await vi.waitFor(async () => expect(await pending()).toEqual(["denied", "later"]));

  // Allowed now (e.g. after sign-in): retried without waiting for the backoff.
  allowed = new Set(["allowed", "later"]);
  const pushes = adapter.push.mock.calls.length;
  syncClient.retryRejectedPushes();
  // The oldest parked event probes alone and is still refused: the retry stops there.
  await vi.waitFor(() => expect(adapter.push).toHaveBeenCalledTimes(pushes + 1));
  await settle();
  expect(adapter.push).toHaveBeenCalledTimes(pushes + 1);
  expect(await pending()).toEqual(["denied", "later"]);
  // The next retry probes the next parked record.
  syncClient.retryRejectedPushes();
  await vi.waitFor(async () => expect(await pending()).toEqual(["denied"]));
  await onPushRejected.mock.calls[0]![0].discard();
  expect(await pending()).toEqual([]);
  await syncClient.dispose();
});

test("going offline pauses sync without giving up leadership", async () => {
  const listeners = new Map<string, () => void>();
  vi.stubGlobal("addEventListener", (type: string, listener: () => void) =>
    listeners.set(type, listener),
  );
  vi.stubGlobal("removeEventListener", (type: string) => listeners.delete(type));
  const leader = client(makeDb(), { syncAdapter: recordingAdapter() });
  const statuses: string[] = [];
  leader.subscribeStatus((event) => statuses.push(event.status));
  leader.startSync();
  await settle();
  expect(statuses.at(-1)).toBe("syncing");

  listeners.get("offline")!();
  expect(statuses.at(-1)).toBe("offline");
  listeners.get("online")!();
  expect(statuses.at(-1)).toBe("syncing");
  expect(leader.role).toBe("leader");

  leader.stopSync();
  listeners.get("online")?.();
  expect(statuses.at(-1)).toBe("stopped");
  await leader.dispose();
});

test("only the leader syncs; follower writes reach its push and pulls reach followers", async () => {
  const fixture = tabs();
  const leaderAdapter = recordingAdapter();
  const followerAdapter = recordingAdapter();
  const leader = client(fixture.adapter(), { syncAdapter: leaderAdapter });
  const follower = client(fixture.adapter(), { syncAdapter: followerAdapter });
  const followerStatuses: string[] = [];
  follower.subscribeStatus((event) => followerStatuses.push(event.status));
  await settle();
  expect([leader.role, follower.role]).toEqual(["leader", "follower"]);

  // The follower asks; the leader starts syncing although it never called startSync.
  follower.startSync();
  await settle();
  expect(followerStatuses.at(-1)).toBe("idle");
  expect(leaderAdapter.pull).toHaveBeenCalled();
  expect(followerAdapter.pull).not.toHaveBeenCalled();
  expect(FakeBroadcastChannel.messages("sync-request")).toHaveLength(1);

  const leaderRemote = vi.fn();
  leader.subscribe(leaderRemote, { stream: "remote" });
  await follower.collections.todos.insert({ id: "f1" } as never);
  await settle();
  expect(leaderRemote).toHaveBeenCalledOnce();
  expect(leaderAdapter.push).toHaveBeenCalledOnce();
  expect(followerAdapter.push).not.toHaveBeenCalled();
  expect(await fixture.store.getPendingEvents()).toEqual([]);

  const followerQuery = vi.fn(async () => "rows");
  follower.liveQuery({ collections: ["todos"], query: followerQuery, onData: vi.fn() });
  await tick();
  followerQuery.mockClear();
  leaderAdapter.commitPull({
    changes: [{ type: "create", collection: "todos", data: { id: "remote" } }],
    checkpoint: {},
  });
  await settle();
  expect(followerQuery).toHaveBeenCalled();
  expect(fixture.rows.has("remote")).toBe(true);
  expect(FakeBroadcastChannel.messages("changes").map((m) => m.source)).toEqual(["local", "pull"]);

  await Promise.all([leader.dispose(), follower.dispose()]);
});

test("a promoted follower resumes sync, pushes the outbox and re-reads live queries", async () => {
  const fixture = tabs();
  const leader = client(fixture.adapter());
  const followerAdapter = recordingAdapter();
  const follower = client(fixture.adapter(), { syncAdapter: followerAdapter });
  const third = client(fixture.adapter());
  follower.startSync();
  third.startSync();
  await settle();
  await follower.collections.todos.insert({ id: "before" } as never);
  const roles: string[] = [];
  follower.subscribeRole((role) => roles.push(role));
  const query = vi.fn(async () => "rows");
  third.liveQuery({ query, onData: vi.fn() });
  await tick();
  query.mockClear();
  FakeBroadcastChannel.posted = [];

  await leader.dispose();
  await settle();
  expect(roles).toEqual(["follower", "leader"]);
  expect(followerAdapter.pull).toHaveBeenCalled();
  // The outbox survived the handoff and the new leader pushed it.
  expect(followerAdapter.push).toHaveBeenCalledOnce();
  expect(query).toHaveBeenCalled();
  // The remaining follower reminds the new leader that it wants sync.
  expect(FakeBroadcastChannel.messages("sync-request")).toHaveLength(1);

  // Repeated role notifications change nothing; demotion stops sync on the old leader.
  (follower as any).dbStorage.setRole("leader");
  expect(roles).toEqual(["follower", "leader"]);
  (follower as any).dbStorage.setRole("follower");
  expect(follower.role).toBe("follower");
  expect((follower as any).syncHandler).toBeUndefined();
  await Promise.all([follower.dispose(), third.dispose()]);
});

test("a gap in another tab's change sequence re-reads live queries", async () => {
  const fixture = tabs();
  const syncClient = client(fixture.adapter());
  const query = vi.fn(async () => "rows");
  syncClient.liveQuery({ query, onData: vi.fn() });
  await tick();
  const other = new FakeBroadcastChannel(syncChannelName("default"));
  const changes = (seq: number) => ({
    t: "changes",
    sender: "other",
    seq,
    source: "local",
    events: [{ type: "delete", collection: "todos", id: seq }],
  });
  other.postMessage(changes(1));
  other.postMessage(changes(2));
  await tick();
  query.mockClear();
  other.postMessage(changes(5));
  await tick();
  // Once for the gap, once for the delivered event.
  expect(query).toHaveBeenCalledTimes(2);
  other.postMessage({ t: "unknown" });
  await tick();
  // Nothing to announce: nothing is posted.
  const posted = FakeBroadcastChannel.posted.length;
  (syncClient as any).tabs.broadcastChanges([], "pull");
  expect(FakeBroadcastChannel.posted).toHaveLength(posted);
  await syncClient.dispose();
});

test("sync clients without BroadcastChannel stay single-context", async () => {
  installTabs({ channels: false });
  const syncClient = createSyncClient(clientConfig(makeDb(), { collections: [collection] }));
  await settle();
  await syncClient.collections.todos.insert({ id: "1" } as never);
  syncClient.startSync();
  await syncClient.dispose();
});

test("startSync after a failed database open keeps the error instead of starting forever", async () => {
  const failure = new Error("storage blocked");
  const dbStorage = fakeDBStorage();
  (dbStorage as { ready: Promise<void> }).ready = Promise.reject(failure);
  const host = new EventTarget();
  vi.stubGlobal("addEventListener", host.addEventListener.bind(host));
  vi.stubGlobal("removeEventListener", host.removeEventListener.bind(host));
  const syncClient = client(makeDb(undefined, undefined, dbStorage));
  const statuses: unknown[] = [];
  await settle();
  syncClient.subscribeStatus((event) => statuses.push(event.error ?? event.status));
  syncClient.startSync();
  host.dispatchEvent(new Event("online"));
  expect(statuses).toEqual([failure, failure, failure]);
  await syncClient.dispose();
});

function waitingStorage() {
  let open!: () => void;
  const dbStorage = fakeDBStorage();
  (dbStorage as { ready: Promise<void> }).ready = new Promise((resolve) => (open = resolve));
  return { dbStorage, open };
}

const noLeader = new LeaderUnavailableError();

test("a late leader clears the startup error and starts the wanted sync", async () => {
  const { dbStorage, open } = waitingStorage();
  const syncClient = client(makeDb(undefined, undefined, dbStorage));
  const statuses: unknown[] = [];
  syncClient.subscribeStatus((event) => statuses.push(event.error ?? event.status));
  dbStorage.fail(noLeader);
  syncClient.startSync();
  expect(statuses).toEqual(["stopped", noLeader, noLeader]);
  open();
  await settle();
  expect(statuses.at(-1)).toBe("syncing");
  await syncClient.dispose();
});

test.each([
  ["stopped when sync is not wanted", false, true, "stopped"],
  ["offline when the network is gone", true, false, "offline"],
])("a late leader clears the startup error: %s", async (_name, wanted, onLine, expected) => {
  const { dbStorage, open } = waitingStorage();
  const syncClient = client(makeDb(undefined, undefined, dbStorage));
  dbStorage.fail(noLeader);
  if (wanted) syncClient.startSync();
  vi.stubGlobal("navigator", { onLine });
  const statuses: unknown[] = [];
  syncClient.subscribeStatus((event) => statuses.push(event.status));
  open();
  await settle();
  expect(statuses).toEqual(["error", expected]);
  await syncClient.dispose();
});

test("a storage error after startup does not block a later startSync", async () => {
  const dbStorage = fakeDBStorage();
  const syncClient = client(makeDb(undefined, undefined, dbStorage));
  await settle();
  const statuses: string[] = [];
  syncClient.subscribeStatus((event) => statuses.push(event.status));
  dbStorage.fail(new Error("worker hiccup"));
  syncClient.startSync();
  expect(statuses).toEqual(["stopped", "error", "starting", "syncing"]);
  await syncClient.dispose();
});
