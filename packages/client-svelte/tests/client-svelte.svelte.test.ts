import { flushSync, mount, unmount, type Component } from "svelte";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createScopedSyncClientSvelte, createSyncClientSvelte } from "../src";
import {
  config,
  manualBackend,
  scopedConfigs,
  setReady,
  tagCollection,
  todoCollection,
} from "./helpers";
import Output from "./Output.svelte";
import Scoped from "./Scoped.svelte";
import Setup from "./Setup.svelte";

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Mount a component. `dispose` may be called more than once. */
function render<P extends Record<string, any>>(component: Component<P>, props: P) {
  const root = document.createElement("div");
  const instance = mount(component, { target: root, props });
  flushSync();
  let disposed = false;
  const dispose = () => {
    if (!disposed) void unmount(instance);
    disposed = true;
  };
  cleanups.push(dispose);
  return { root, dispose };
}

/** Run `setup` in a component, and return what it returns. */
function withSetup<T>(setup: () => T): { result: T; dispose: () => void } {
  let result!: T;
  const { dispose } = render(Setup as Component<{ setup: () => void }>, {
    setup: () => {
      result = setup();
    },
  });
  return { result, dispose };
}

test("a live query follows writes and stops with its component", async () => {
  const svelte = createSyncClientSvelte(config());
  const query = vi.fn(async () => query.mock.calls.length);
  const { result, dispose } = withSetup(() => {
    expect(svelte.useSyncClient()).toBe(svelte.syncClient);
    return svelte.useLiveQuery({ collections: ["todos"] as never, query });
  });
  expect([result.data, result.isPending]).toEqual([undefined, true]);
  await vi.waitFor(() => expect(result.data).toBe(1));
  expect(result.isPending).toBe(false);

  await svelte.syncClient.collections.todos!.insert({ id: "a" } as never);
  await vi.waitFor(() => expect(result.data).toBe(2));
  dispose();
  await svelte.syncClient.collections.todos!.insert({ id: "b" } as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(query).toHaveBeenCalledTimes(2);
});

test("a live query reruns once when state that it reads changes", async () => {
  const svelte = createSyncClientSvelte(config());
  let filter = $state("all");
  let search = $state("");
  const unrelated = $state({ count: 0 });
  const query = vi.fn(async () => `${filter}:${search}`);
  const { result } = withSetup(() => svelte.useLiveQuery({ query }));
  await vi.waitFor(() => expect(result.data).toBe("all:"));

  unrelated.count += 1;
  flushSync();
  expect([unrelated.count, result.isPending]).toEqual([1, false]);
  filter = "done";
  search = "milk";
  flushSync();
  // The last result stays while the new one loads.
  expect([result.data, result.isPending]).toEqual(["all:", true]);
  await vi.waitFor(() => expect(result.data).toBe("done:milk"));
  expect(query).toHaveBeenCalledTimes(2);

  filter = "open";
  await vi.waitFor(() => expect(result.data).toBe("open:milk"));
});

test("a live query reports a failure, and recovers", async () => {
  const svelte = createSyncClientSvelte(config());
  let fail = $state(true);
  const { result } = withSetup(() =>
    svelte.useLiveQuery({
      query: () => {
        if (fail) throw new Error("query failed");
        return "ok";
      },
    }),
  );
  await vi.waitFor(() => expect(result.error?.message).toBe("query failed"));
  fail = false;
  await vi.waitFor(() => expect(result.data).toBe("ok"));
  expect(result.error).toBeUndefined();
});

test("usePendingWrites is pending until the outbox is read, then follows it", async () => {
  const svelte = createSyncClientSvelte(config({ syncAdapter: manualBackend().syncAdapter }));
  const { result } = withSetup(() => svelte.usePendingWrites());
  expect({ ...result }).toEqual({ total: 0, rejected: 0, byCollection: {}, isPending: true });
  await vi.waitFor(() => expect(result.isPending).toBe(false));
  await svelte.syncClient.collections.todos!.insert({ id: "a" } as never);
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
  const svelte = createSyncClientSvelte(config({ syncAdapter }));
  const { result } = withSetup(() => svelte.usePullState());
  expect(result).toMatchObject({ available: false, hasRemoteData: undefined });
  svelte.syncClient.startSync();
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
  const svelte = createSyncClientSvelte(config({ collections, syncAdapter }));
  let names = $state(["todos"]);
  const query = vi.fn(async () => query.mock.calls.length);
  const { result } = withSetup(() => ({
    rows: svelte.useLiveQuery({ collections: () => names as never, query }),
    pull: svelte.usePullState(() => names as never),
  }));
  await vi.waitFor(() => expect(result.rows.data).toBe(1));
  expect(Object.keys(result.pull.collections)).toEqual(["todos"]);

  names = ["tags"];
  await vi.waitFor(() => expect(result.rows.data).toBe(2));
  expect(Object.keys(result.pull.collections)).toEqual(["tags"]);
  await svelte.syncClient.collections.todos!.insert({ id: "a" } as never);
  await svelte.syncClient.collections.tags!.insert({ id: "b" } as never);
  await vi.waitFor(() => expect(result.rows.data).toBe(3));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(query).toHaveBeenCalledTimes(3);
});

/** An app with a scoped provider; its content shows a number that is new for each mount. */
function mountScoped(configs: ReturnType<typeof scopedConfigs>, withFallback = true) {
  const svelte = createScopedSyncClientSvelte(configs);
  const clients: unknown[] = [];
  const Content: Component = (internals) =>
    Output(internals, { mounted: () => clients.push(svelte.useSyncClient()) });
  const props = $state({
    SyncClientProvider: svelte.SyncClientProvider,
    Content,
    scope: "alice",
    withFallback,
  });
  return { ...render(Scoped as Component<any>, props), props, clients };
}

const text = (root: HTMLElement) => root.textContent.trim();

test("the scoped provider shows the fallback, and switches clients with the scope", async () => {
  const configs = scopedConfigs();
  const { root, dispose, props, clients } = mountScoped(configs);
  expect(text(root)).toBe("opening");
  await vi.waitFor(() => expect(text(root)).toBe("mount 1"));

  props.scope = "bob";
  flushSync();
  expect(text(root)).toBe("opening");
  await vi.waitFor(() => expect(text(root)).toBe("mount 2"));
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
  const { root, props, clients } = mountScoped(configs, false);
  expect(text(root)).toBe("");
  await vi.waitFor(() => expect(settle.alice).toBeDefined());
  props.scope = "bob";
  await vi.waitFor(() => expect(settle.bob).toBeDefined());
  props.scope = "carol";
  flushSync();
  settle.alice!.open();
  settle.bob!.fail(new Error("bob cannot open"));
  await vi.waitFor(() => expect(text(root)).toBe("mount 1"));
  expect(clients).toHaveLength(1);
});

test("coming back to a scope before the next one opened does not show its closed client", async () => {
  const configs = scopedConfigs((scope, db) => {
    if (scope === "bob") setReady(db, new Promise(() => {}));
  });
  const { root, props, clients } = mountScoped(configs);
  await vi.waitFor(() => expect(text(root)).toBe("mount 1"));
  props.scope = "bob";
  await vi.waitFor(() => expect(configs.closed).toEqual(["alice"]));

  props.scope = "alice";
  flushSync();
  expect(text(root)).toBe("opening");
  await vi.waitFor(() => expect(text(root)).toBe("mount 2"));
  expect(clients[1]).not.toBe(clients[0]);
});

test("a scope whose database cannot open throws to the boundary", async () => {
  const { root } = mountScoped(
    scopedConfigs((_scope, db) => setReady(db, Promise.reject(new Error("cannot open")))),
  );
  await vi.waitFor(() => expect(text(root)).toBe("cannot open"));
});

test("scoped functions reject use outside the provider", () => {
  const svelte = createScopedSyncClientSvelte(scopedConfigs());
  withSetup(() =>
    expect(() => svelte.useSyncClient()).toThrow("useSyncClient must be used within"),
  );
});
