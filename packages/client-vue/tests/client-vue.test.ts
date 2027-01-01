import { afterEach, expect, test, vi } from "vite-plus/test";
import { createApp, defineComponent, h, nextTick, onErrorCaptured, ref, type App } from "vue";
import { createScopedSyncClientVue, createSyncClientVue } from "../src";
import {
  config,
  manualBackend,
  scopedConfigs,
  setReady,
  tagCollection,
  todoCollection,
} from "./helpers";

const apps: App[] = [];

/** Run `setup` in a component, and return what it returns. */
function withSetup<T>(setup: () => T): { result: T; app: App } {
  let result!: T;
  const app = createApp({
    setup() {
      result = setup();
      return () => null;
    },
  });
  app.mount(document.createElement("div"));
  apps.push(app);
  return { result, app };
}

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
});

test("a live query follows writes and stops with its component", async () => {
  const vue = createSyncClientVue(config());
  const query = vi.fn(async () => query.mock.calls.length);
  const { result, app } = withSetup(() => {
    expect(vue.useSyncClient()).toBe(vue.syncClient);
    return vue.useLiveQuery({ collections: ["todos"] as never, query });
  });
  expect([result.data.value, result.isPending.value]).toEqual([undefined, true]);
  await vi.waitFor(() => expect(result.data.value).toBe(1));
  expect(result.isPending.value).toBe(false);

  await vue.syncClient.collections.todos!.insert({ id: "a" } as never);
  await vi.waitFor(() => expect(result.data.value).toBe(2));
  app.unmount();
  await vue.syncClient.collections.todos!.insert({ id: "b" } as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(query).toHaveBeenCalledTimes(2);
});

test("a live query reruns once when refs that it reads change", async () => {
  const vue = createSyncClientVue(config());
  const filter = ref("all");
  const search = ref("");
  const unrelated = ref(0);
  const query = vi.fn(async () => `${filter.value}:${search.value}`);
  const { result } = withSetup(() => vue.useLiveQuery({ query }));
  await vi.waitFor(() => expect(result.data.value).toBe("all:"));

  unrelated.value = 1;
  await nextTick();
  expect(result.isPending.value).toBe(false);
  filter.value = "done";
  search.value = "milk";
  await nextTick();
  // The last result stays while the new one loads.
  expect([result.data.value, result.isPending.value]).toEqual(["all:", true]);
  await vi.waitFor(() => expect(result.data.value).toBe("done:milk"));
  expect(query).toHaveBeenCalledTimes(2);

  filter.value = "open";
  await vi.waitFor(() => expect(result.data.value).toBe("open:milk"));
});

test("a live query reports a failure, and recovers", async () => {
  const vue = createSyncClientVue(config());
  const fail = ref(true);
  const { result } = withSetup(() =>
    vue.useLiveQuery({
      query: () => {
        if (fail.value) throw new Error("query failed");
        return "ok";
      },
    }),
  );
  await vi.waitFor(() => expect(result.error.value?.message).toBe("query failed"));
  fail.value = false;
  await vi.waitFor(() => expect(result.data.value).toBe("ok"));
  expect(result.error.value).toBeUndefined();
});

test("usePendingWrites is pending until the outbox is read, then follows it", async () => {
  const vue = createSyncClientVue(config({ syncAdapter: manualBackend().syncAdapter }));
  const { result } = withSetup(() => vue.usePendingWrites());
  const values = () => [
    result.total.value,
    result.rejected.value,
    result.byCollection.value,
    result.isPending.value,
  ];
  expect(values()).toEqual([0, 0, {}, true]);
  await vi.waitFor(() => expect(result.isPending.value).toBe(false));
  await vue.syncClient.collections.todos!.insert({ id: "a" } as never);
  await vi.waitFor(() => expect(values()).toEqual([1, 0, { todos: 1 }, false]));
});

test("usePullState follows the pull", async () => {
  const { streams, syncAdapter } = manualBackend();
  const vue = createSyncClientVue(config({ syncAdapter }));
  const { result } = withSetup(() => vue.usePullState());
  expect([result.available.value, result.hasRemoteData.value]).toEqual([false, undefined]);
  vue.syncClient.startSync();
  await vi.waitFor(() => expect(streams).toHaveLength(1));
  streams[0].onPreviewed({ collection: "todos", hasData: true });
  streams[0].onCount({ collection: "todos", total: 5 });
  await vi.waitFor(() => expect(result.progress.value.total).toBe(5));
  expect([result.available.value, result.hasRemoteData.value]).toEqual([true, true]);
  expect(result.caughtUp.value).toBe(false);
  expect(Object.keys(result.collections.value)).toEqual(["todos"]);
});

test("a list of collections from a function follows its changes", async () => {
  const { syncAdapter } = manualBackend();
  const collections = [todoCollection, tagCollection];
  const vue = createSyncClientVue(config({ collections, syncAdapter }));
  const names = ref(["todos"]);
  const query = vi.fn(async () => query.mock.calls.length);
  const { result } = withSetup(() => ({
    rows: vue.useLiveQuery({ collections: () => names.value as never, query }),
    pull: vue.usePullState(() => names.value as never),
  }));
  await vi.waitFor(() => expect(result.rows.data.value).toBe(1));
  expect(Object.keys(result.pull.collections.value)).toEqual(["todos"]);

  names.value = ["tags"];
  await vi.waitFor(() => expect(result.rows.data.value).toBe(2));
  expect(Object.keys(result.pull.collections.value)).toEqual(["tags"]);
  await vue.syncClient.collections.todos!.insert({ id: "a" } as never);
  await vue.syncClient.collections.tags!.insert({ id: "b" } as never);
  await vi.waitFor(() => expect(result.rows.data.value).toBe(3));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(query).toHaveBeenCalledTimes(3);
});

/** An app with a scoped provider; its content shows a number that is new for each mount. */
function mountScoped(configs: ReturnType<typeof scopedConfigs>, withFallback = true) {
  const vue = createScopedSyncClientVue(configs);
  const scope = ref("alice");
  const clients: unknown[] = [];
  const Content = defineComponent({
    setup() {
      const mount = clients.push(vue.useSyncClient());
      return () => h("output", `mount ${mount}`);
    },
  });
  const root = document.createElement("div");
  const app = createApp({
    setup() {
      const error = ref<Error>();
      onErrorCaptured((reason) => {
        error.value = reason as Error;
        return false;
      });
      return () =>
        error.value
          ? error.value.message
          : h(
              vue.SyncClientProvider,
              { scope: scope.value },
              { default: () => h(Content), ...(withFallback && { fallback: () => "opening" }) },
            );
    },
  });
  app.mount(root);
  apps.push(app);
  return { vue, app, root, scope, clients };
}

test("the scoped provider shows the fallback, and switches clients with the scope", async () => {
  const configs = scopedConfigs();
  const { app, root, scope, clients } = mountScoped(configs);
  expect(root.textContent).toBe("opening");
  await vi.waitFor(() => expect(root.textContent).toBe("mount 1"));

  scope.value = "bob";
  await nextTick();
  expect(root.textContent).toBe("opening");
  await vi.waitFor(() => expect(root.textContent).toBe("mount 2"));
  expect(clients[1]).not.toBe(clients[0]);
  await vi.waitFor(() => expect(configs.closed).toEqual(["alice"]));
  app.unmount();
  await vi.waitFor(() => expect(configs.closed).toEqual(["alice", "bob"]));
});

test("a scope that opens or fails after a switch is ignored", async () => {
  const settle: Record<string, { open: () => void; fail: (error: Error) => void }> = {};
  const configs = scopedConfigs((scope, db) => {
    if (scope === "carol") return;
    setReady(db, new Promise((open, fail) => (settle[scope] = { open, fail })));
  });
  const { root, scope, clients } = mountScoped(configs, false);
  expect(root.textContent).toBe("");
  await vi.waitFor(() => expect(settle.alice).toBeDefined());
  scope.value = "bob";
  await vi.waitFor(() => expect(settle.bob).toBeDefined());
  scope.value = "carol";
  await nextTick();
  settle.alice!.open();
  settle.bob!.fail(new Error("bob cannot open"));
  await vi.waitFor(() => expect(root.textContent).toBe("mount 1"));
  expect(clients).toHaveLength(1);
});

test("coming back to a scope before the next one opened does not show its closed client", async () => {
  const configs = scopedConfigs((scope, db) => {
    if (scope === "bob") setReady(db, new Promise(() => {}));
  });
  const { root, scope, clients } = mountScoped(configs);
  await vi.waitFor(() => expect(root.textContent).toBe("mount 1"));
  scope.value = "bob";
  await vi.waitFor(() => expect(configs.closed).toEqual(["alice"]));

  scope.value = "alice";
  await nextTick();
  expect(root.textContent).toBe("opening");
  await vi.waitFor(() => expect(root.textContent).toBe("mount 2"));
  expect(clients[1]).not.toBe(clients[0]);
});

test("a scope whose database cannot open throws to the parent", async () => {
  const { root } = mountScoped(
    scopedConfigs((_scope, db) => setReady(db, Promise.reject(new Error("cannot open")))),
  );
  await vi.waitFor(() => expect(root.textContent).toBe("cannot open"));
});

test("scoped composables reject use outside the provider", () => {
  const vue = createScopedSyncClientVue(scopedConfigs());
  withSetup(() => expect(() => vue.useSyncClient()).toThrow("useSyncClient must be used within"));
});
