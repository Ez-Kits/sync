import { render } from "@solidjs/web";
import { createComponent, createMemo, createSignal, Errored, flush, type Element } from "solid-js";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createScopedSyncClientSolid, createSyncClientSolid } from "../src";
import {
  config,
  manualBackend,
  scopedConfigs,
  setReady,
  tagCollection,
  todoCollection,
} from "./helpers";

const cleanups: (() => void)[] = [];
/** Solid's development build reports misuse, such as an untracked read, as a warning. */
const warn = vi.spyOn(console, "warn");

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  expect(warn).not.toHaveBeenCalled();
});

function mount(content: () => Element) {
  const root = document.createElement("div");
  const dispose = render(content, root);
  cleanups.push(dispose);
  flush();
  return { root, dispose };
}

/** Run `setup` in a component, and return what it returns. */
function withSetup<T>(setup: () => T): { result: T; dispose: () => void } {
  let result!: T;
  const { dispose } = mount(() =>
    createComponent(() => {
      result = setup();
      return null;
    }, {}),
  );
  return { result, dispose };
}

test("a live query follows writes and stops with its component", async () => {
  const solid = createSyncClientSolid(config());
  const query = vi.fn(async () => query.mock.calls.length);
  const { result, dispose } = withSetup(() => {
    expect(solid.useSyncClient()).toBe(solid.syncClient);
    return solid.useLiveQuery({ collections: ["todos"] as never, query });
  });
  expect([result.data, result.isPending]).toEqual([undefined, true]);
  await vi.waitFor(() => expect(result.data).toBe(1));
  expect(result.isPending).toBe(false);

  await solid.syncClient.collections.todos!.insert({ id: "a" } as never);
  await vi.waitFor(() => expect(result.data).toBe(2));
  dispose();
  await solid.syncClient.collections.todos!.insert({ id: "b" } as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(query).toHaveBeenCalledTimes(2);
});

test("a live query updates the DOM", async () => {
  const solid = createSyncClientSolid(config());
  const { root } = mount(() =>
    createComponent(() => {
      const result = solid.useLiveQuery({ query: async () => "rows" });
      return (() => (result.isPending ? "pending" : result.data)) as unknown as Element;
    }, {}),
  );
  expect(root.textContent).toBe("pending");
  await vi.waitFor(() => expect(root.textContent).toBe("rows"));
});

test("a live query reruns once when signals that it reads change", async () => {
  const solid = createSyncClientSolid(config());
  const [filter, setFilter] = createSignal("all");
  const [search, setSearch] = createSignal("");
  const [, setUnrelated] = createSignal(0);
  const query = vi.fn(async () => `${filter()}:${search()}`);
  const { result } = withSetup(() => solid.useLiveQuery({ query }));
  await vi.waitFor(() => expect(result.data).toBe("all:"));

  setUnrelated(1);
  flush();
  expect(result.isPending).toBe(false);
  setFilter("done");
  setSearch("milk");
  flush();
  // The last result stays while the new one loads.
  expect([result.data, result.isPending]).toEqual(["all:", true]);
  await vi.waitFor(() => expect(result.data).toBe("done:milk"));
  expect(query).toHaveBeenCalledTimes(2);

  setFilter("open");
  await vi.waitFor(() => expect(result.data).toBe("open:milk"));
});

test("a live query reports a failure, and recovers", async () => {
  const solid = createSyncClientSolid(config());
  const [fail, setFail] = createSignal(true);
  const { result } = withSetup(() =>
    solid.useLiveQuery({
      query: () => {
        if (fail()) throw new Error("query failed");
        return "ok";
      },
    }),
  );
  await vi.waitFor(() => expect(result.error?.message).toBe("query failed"));
  setFail(false);
  await vi.waitFor(() => expect(result.data).toBe("ok"));
  expect(result.error).toBeUndefined();
});

test("a live query waits for an async value that it reads", async () => {
  const solid = createSyncClientSolid(config());
  let answer!: (listId: string) => void;
  const listId = new Promise<string>((resolve) => (answer = resolve));
  const query = vi.fn();
  const { result } = withSetup(() => {
    const currentList = createMemo(() => listId);
    return solid.useLiveQuery({
      query: () => {
        query();
        return `rows of ${currentList()}`;
      },
    });
  });
  await vi.waitFor(() => expect(query).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect([result.isPending, result.error]).toEqual([true, undefined]);
  answer("home");
  await vi.waitFor(() => expect(result.data).toBe("rows of home"));
});

test("usePendingWrites is pending until the outbox is read, then follows it", async () => {
  const solid = createSyncClientSolid(config({ syncAdapter: manualBackend().syncAdapter }));
  const { result } = withSetup(() => solid.usePendingWrites());
  expect({ ...result }).toEqual({ total: 0, rejected: 0, byCollection: {}, isPending: true });
  await vi.waitFor(() => expect(result.isPending).toBe(false));
  await solid.syncClient.collections.todos!.insert({ id: "a" } as never);
  await vi.waitFor(() =>
    expect({ ...result }).toEqual({
      total: 1,
      rejected: 0,
      byCollection: { todos: 1 },
      isPending: false,
    }),
  );
});

test("usePullState follows the pull", async () => {
  const { streams, syncAdapter } = manualBackend();
  const solid = createSyncClientSolid(config({ syncAdapter }));
  const { result } = withSetup(() => solid.usePullState());
  expect(result).toMatchObject({ available: false, hasRemoteData: undefined });
  solid.syncClient.startSync();
  await vi.waitFor(() => expect(streams).toHaveLength(1));
  streams[0].onPreviewed({ collection: "todos", hasData: true });
  streams[0].onCount({ collection: "todos", total: 5 });
  await vi.waitFor(() => expect(result.progress.total).toBe(5));
  expect(result).toMatchObject({ available: true, hasRemoteData: true, caughtUp: false });
  expect(Object.keys(result.collections)).toEqual(["todos"]);
});

test("a list of collections from a function follows its changes", async () => {
  const { syncAdapter } = manualBackend();
  const collections = [todoCollection, tagCollection];
  const solid = createSyncClientSolid(config({ collections, syncAdapter }));
  const [names, setNames] = createSignal(["todos"]);
  const query = vi.fn(async () => query.mock.calls.length);
  const { result } = withSetup(() => ({
    rows: solid.useLiveQuery({ collections: () => names() as never, query }),
    pull: solid.usePullState(() => names() as never),
  }));
  await vi.waitFor(() => expect(result.rows.data).toBe(1));
  expect(Object.keys(result.pull.collections)).toEqual(["todos"]);

  setNames(["tags"]);
  await vi.waitFor(() => expect(result.rows.data).toBe(2));
  expect(Object.keys(result.pull.collections)).toEqual(["tags"]);
  await solid.syncClient.collections.todos!.insert({ id: "a" } as never);
  await solid.syncClient.collections.tags!.insert({ id: "b" } as never);
  await vi.waitFor(() => expect(result.rows.data).toBe(3));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(query).toHaveBeenCalledTimes(3);
});

test("a live query waits for an async list of collections", async () => {
  const solid = createSyncClientSolid(config());
  let answer!: (names: string[]) => void;
  const names = new Promise<string[]>((resolve) => (answer = resolve));
  const { result } = withSetup(() => {
    const current = createMemo(() => names);
    return solid.useLiveQuery({ collections: () => current() as never, query: () => "rows" });
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect([result.data, result.isPending, result.error]).toEqual([undefined, true, undefined]);
  answer(["todos"]);
  await vi.waitFor(() => expect(result.data).toBe("rows"));
});

/** An app with a scoped provider; its content shows a number that is new for each mount. */
function mountScoped(configs: ReturnType<typeof scopedConfigs>, fallback?: Element) {
  const solid = createScopedSyncClientSolid(configs);
  const [scope, setScope] = createSignal("alice");
  const clients: unknown[] = [];
  function Content() {
    return `mount ${clients.push(solid.useSyncClient())}`;
  }
  const view = mount(() =>
    createComponent(Errored, {
      fallback: (error: () => unknown) => (error() as Error).message,
      get children() {
        return createComponent(solid.SyncClientProvider, {
          get scope() {
            return scope();
          },
          fallback,
          get children() {
            return createComponent(Content, {});
          },
        });
      },
    }),
  );
  return { ...view, setScope, clients };
}

test("the scoped provider shows the fallback, and switches clients with the scope", async () => {
  const configs = scopedConfigs();
  const { root, dispose, setScope, clients } = mountScoped(configs, "opening");
  expect(root.textContent).toBe("opening");
  await vi.waitFor(() => expect(root.textContent).toBe("mount 1"));

  setScope("bob");
  flush();
  expect(root.textContent).toBe("opening");
  await vi.waitFor(() => expect(root.textContent).toBe("mount 2"));
  expect(clients[1]).not.toBe(clients[0]);
  await vi.waitFor(() => expect(configs.closed).toEqual(["alice"]));
  dispose();
  await vi.waitFor(() => expect(configs.closed).toEqual(["alice", "bob"]));
});

test("a scope that opens or fails after a switch is ignored", async () => {
  const settle: Record<string, { open: () => void; fail: (error: Error) => void }> = {};
  const configs = scopedConfigs((scope, db) => {
    if (scope === "carol") return;
    setReady(db, new Promise((open, fail) => (settle[scope] = { open, fail })));
  });
  const { root, setScope, clients } = mountScoped(configs);
  expect(root.textContent).toBe("");
  await vi.waitFor(() => expect(settle.alice).toBeDefined());
  setScope("bob");
  await vi.waitFor(() => expect(settle.bob).toBeDefined());
  setScope("carol");
  flush();
  settle.alice!.open();
  settle.bob!.fail(new Error("bob cannot open"));
  await vi.waitFor(() => expect(root.textContent).toBe("mount 1"));
  expect(clients).toHaveLength(1);
});

test("coming back to a scope before the next one opened does not show its closed client", async () => {
  const configs = scopedConfigs((scope, db) => {
    if (scope === "bob") setReady(db, new Promise(() => {}));
  });
  const { root, setScope, clients } = mountScoped(configs, "opening");
  await vi.waitFor(() => expect(root.textContent).toBe("mount 1"));
  setScope("bob");
  await vi.waitFor(() => expect(configs.closed).toEqual(["alice"]));

  setScope("alice");
  flush();
  expect(root.textContent).toBe("opening");
  await vi.waitFor(() => expect(root.textContent).toBe("mount 2"));
  expect(clients[1]).not.toBe(clients[0]);
});

test("a scope whose database cannot open throws to the error boundary", async () => {
  const { root } = mountScoped(
    scopedConfigs((_scope, db) => setReady(db, Promise.reject(new Error("cannot open")))),
  );
  await vi.waitFor(() => expect(root.textContent).toBe("cannot open"));
});

test("scoped primitives reject use outside the provider", () => {
  const solid = createScopedSyncClientSolid(scopedConfigs());
  withSetup(() => expect(() => solid.useSyncClient()).toThrow("useSyncClient must be used within"));
});
