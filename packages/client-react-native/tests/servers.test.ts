import { describe, expect, test, vi } from "vite-plus/test";
import {
  createSyncClient,
  durableObject,
  PushConflictError,
  PushRejectedError,
  type PullOptions,
  type SyncAdapter,
  type SyncClientConfig,
  syncCollection,
} from "../src";
import { opened, receive, reply, sent, settle, take } from "./native.ts";

const collections = [
  syncCollection<{ id: string }>("todos"),
  syncCollection<{ group: string; user: number }>("members", { key: ["group", "user"] }),
];

async function openClient(config: Partial<SyncClientConfig>) {
  createSyncClient({ database: null, collections, ...config });
  return opened();
}

const adapter = (own: Partial<SyncAdapter>): SyncAdapter => ({ pull() {}, push() {}, ...own });

test("describes adapters by their collections and revisions", async () => {
  const { open } = await openClient({
    servers: [
      adapter({ collections: ["members"], revisionedCollections: ["members"] }),
      adapter({}),
    ],
  });
  expect(open.servers).toEqual([
    { kind: "custom", collections: ["members"], keepsRevisions: true },
    { kind: "custom", keepsRevisions: false },
  ]);
  const mixed = adapter({ revisionedCollections: ["todos"] });
  expect(() => createSyncClient({ database: null, collections, servers: [mixed] })).toThrow(
    "for all of its collections or for none",
  );
});

test("gets a token for each request", async () => {
  const token = vi.fn(async () => "secret");
  const { ask } = await openClient({
    servers: [
      adapter({ collections: ["todos"] }),
      durableObject({ url: "https://a.example", token }),
    ],
  });
  const request = await ask({ kind: "token", server: 1 });
  expect(await take("answer")).toEqual({ type: "answer", request, value: "secret" });
  token.mockRejectedValueOnce("signed out");
  await ask({ kind: "token", server: 1 });
  expect((await take("answer")).error).toEqual({ message: "signed out" });

  // The engine gave up on it, as the client was paused.
  let signIn!: (token: string) => void;
  token.mockReturnValueOnce(new Promise((done) => (signIn = done)));
  receive({ type: "cancel", request: await ask({ kind: "token", server: 1 }) });
  signIn("late");
  await settle();
  expect(sent).toEqual([]);
});

describe("resolveConflict", () => {
  const change = { collection: "todos", recordId: "7" };

  test("answers with the decision", async () => {
    const resolveConflict = vi.fn(() => ({ data: { id: 7, title: "both" } }));
    const { ask, open } = await openClient({ resolveConflict });
    expect(open.resolves).toBe(true);
    const remote = { ...change, type: "update" as const, data: { id: 7 } };
    await ask({ kind: "resolve", remote, local: { id: 7, title: "mine" } });
    expect((await take("answer")).value).toEqual({ data: { id: 7, title: "both" } });
    expect(resolveConflict).toHaveBeenCalledWith({
      remote: { type: "update", collection: "todos", data: { id: 7 } },
      local: { id: 7, title: "mine" },
    });
    await ask({ kind: "resolve", remote, local: null });
    expect(resolveConflict).toHaveBeenLastCalledWith(expect.objectContaining({ local: undefined }));
  });

  test("names the key of a deleted record", async () => {
    const resolveConflict = vi.fn(() => "remote" as const);
    const { ask } = await openClient({ resolveConflict });
    const ids = async (remote: { collection: string; recordId: string }, local: object | null) => {
      await ask({ kind: "resolve", remote: { type: "delete", ...remote }, local: local as never });
      return resolveConflict.mock.lastCall as unknown as [unknown];
    };
    const deleted = (collection: string, id: unknown) => ({ type: "delete", collection, id });
    expect(await ids(change, { id: 7 })).toEqual([
      { remote: deleted("todos", 7), local: { id: 7 } },
    ]);
    expect(await ids(change, null)).toEqual([{ remote: deleted("todos", "7"), local: undefined }]);
    const member = { collection: "members", recordId: '["g",1]' };
    expect(await ids(member, null)).toEqual([
      { remote: deleted("members", { group: "g", user: 1 }), local: undefined },
    ]);
  });
});

describe("pull", () => {
  const ask = (checkpoints: Record<string, string> = {}) => ({
    kind: "pull" as const,
    server: 0,
    collections: ["todos", "members"],
    checkpoints,
  });

  test("delivers until the engine stops it", async () => {
    const stop = vi.fn();
    let pull!: Required<PullOptions>;
    const server = adapter({
      pull(options) {
        pull = options as Required<PullOptions>;
        return stop;
      },
    });
    const client = await openClient({ servers: [server] });
    const request = await client.ask(ask({ todos: '{"at":1}' }));
    expect(pull.checkpoint).toEqual({ todos: { at: 1 } });

    const changes = [{ type: "update" as const, collection: "todos", data: { id: "a" }, rev: 2 }];
    pull.onCount({ collection: "todos", total: 1 });
    pull.commitChanges({ changes, checkpoint: {}, preview: true });
    pull.onPreviewed({ collection: "todos", hasData: true });
    pull.commitChanges({ changes, checkpoint: { todos: { at: 2 }, members: undefined } });
    pull.onCaughtUp(["todos"]);
    expect(sent.map((message) => "delivery" in message && message.delivery)).toEqual([
      { kind: "count", collection: "todos", total: 1 },
      { kind: "commit", changes, checkpoints: {}, preview: true },
      { kind: "previewed", collection: "todos", hasData: true },
      { kind: "commit", changes, checkpoints: { todos: '{"at":2}' }, preview: false },
      { kind: "caughtUp", collections: ["todos"] },
    ]);
    expect(sent).toMatchObject(sent.map(() => ({ type: "deliver", request })));
    sent.length = 0;

    expect(stop).not.toHaveBeenCalled();
    receive({ type: "cancel", request });
    receive({ type: "cancel", request });
    expect(stop).toHaveBeenCalledOnce();
    pull.onCaughtUp();
    pull.onError("late");
    expect(sent).toEqual([]);
  });

  test("stops an adapter that was still starting", async () => {
    const stop = vi.fn();
    let start!: () => void;
    const server = adapter({ pull: () => new Promise((done) => (start = () => done(stop))) });
    const client = await openClient({ servers: [server] });
    receive({ type: "cancel", request: await client.ask(ask()) });
    start();
    await settle();
    expect(stop).toHaveBeenCalledOnce();
  });

  test("reports an error once, and cleans up", async () => {
    const stop = vi.fn();
    let pull!: Required<PullOptions>;
    const server = adapter({
      pull(options) {
        pull = options as Required<PullOptions>;
        return stop;
      },
    });
    const client = await openClient({ servers: [server] });
    const request = await client.ask(ask());
    pull.onError(new Error("connection lost"));
    pull.onError(new Error("again"));
    expect(sent).toEqual([{ type: "answer", request, error: { message: "connection lost" } }]);
    expect(stop).toHaveBeenCalledOnce();
  });

  test("uses the adapter's checkpoint serializer", async () => {
    const seen: unknown[] = [];
    const server = adapter({
      checkpointSerializer: {
        serialize: (date: Date) => date.toISOString(),
        deserialize(value) {
          if (value === "bad") throw new Error("not a date");
          return new Date(value);
        },
      },
      pull({ checkpoint, commitChanges }) {
        seen.push(checkpoint);
        commitChanges({ changes: [], checkpoint: { todos: new Date(1) } });
      },
    });
    const client = await openClient({ servers: [server] });
    await client.ask(ask({ todos: new Date(0).toISOString() }));
    expect(seen).toEqual([{ todos: new Date(0) }]);
    expect((await take("deliver")).delivery).toMatchObject({
      checkpoints: { todos: "1970-01-01T00:00:00.001Z" },
    });
    await client.ask(ask({ todos: "bad" }));
    expect((await take("answer")).error).toEqual({ message: "not a date" });
  });
});

describe("push", () => {
  const events = [
    { type: "create" as const, collection: "todos", data: { id: "a" }, eventId: "1" },
    { type: "delete" as const, collection: "todos", id: "b", eventId: "2" },
  ];
  const ask = { kind: "push" as const, server: 0, clientId: "device", events };

  test("commits what the server saved", async () => {
    const push = vi.fn<SyncAdapter["push"]>(async ({ events, commitChanges }) => {
      await commitChanges({ events: events.slice(0, 1) });
      // Not awaited, and still waited for.
      void commitChanges({ events: [...events.slice(1), { ...events[0]!, eventId: undefined }] });
    });
    const client = await openClient({ servers: [adapter({ push })] });
    const request = await client.ask(ask);
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ events, clientId: "device" }));
    const first = await take("accept");
    expect(first).toMatchObject({ request, writes: ["1"] });
    await reply(first);
    const second = await take("accept");
    expect(second.writes).toEqual(["2"]);
    expect(sent).toEqual([]);
    await reply(second);
    expect(sent).toEqual([{ type: "answer", request }]);
  });

  test("sends again what was not committed", async () => {
    const client = await openClient({ servers: [adapter({})] });
    await client.ask(ask);
    expect((await take("answer")).error!.message).toContain("without commitChanges for 2 of 2");
  });

  test("tells refusals and conflicts from other errors", async () => {
    const push = vi.fn<SyncAdapter["push"]>();
    const client = await openClient({ servers: [adapter({ push })] });
    const failWith = async (error: unknown) => {
      push.mockRejectedValueOnce(error);
      await client.ask(ask);
      return (await take("answer")).error;
    };
    expect(await failWith(new Error("offline"))).toEqual({ message: "offline", permanent: false });
    expect(await failWith(undefined)).toEqual({ message: "undefined", permanent: false });
    expect(await failWith(new PushRejectedError())).toEqual({
      message: "The server refused the push.",
      permanent: true,
    });
    const now = [{ type: "update" as const, collection: "todos", data: { id: "a" }, rev: 3 }];
    expect(await failWith(new PushConflictError(now))).toEqual({
      message: "Another device changed these records first.",
      permanent: false,
      events: now,
    });
  });
});
