import { act, cleanup, render, renderHook } from "@testing-library/react";
import { Component, memo, type ReactNode, StrictMode } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  createScopedSyncClientReactNative,
  createSyncClientReactNative,
  syncCollection,
  type SyncClient,
} from "../src";
import { opened, pullState, refuse, reply, sent, settle, take, takeCall } from "./native.ts";

interface Todo {
  id: string;
  title: string;
}
const todos = syncCollection<Todo>("todos");

afterEach(cleanup);

async function openClient() {
  const sync = createSyncClientReactNative({ database: null, collections: [todos] });
  return { ...sync, ...(await opened()) };
}

const update = (recordId: string) => ({
  type: "localChanges" as const,
  changes: [{ type: "update" as const, collection: "todos", recordId, data: {} }],
});

test("useRows renders only the rows that changed", async () => {
  const { useRows, emit } = await openClient();
  const renders = vi.fn();
  const Item = memo(({ todo }: { todo: Todo }) => {
    renders(todo.title);
    return <li>{todo.title}</li>;
  });
  function List() {
    const { data, isPending, error } = useRows(todos);
    if (error) return error.message;
    if (isPending) return "loading";
    return data!.map((todo) => <Item key={todo.id} todo={todo} />);
  }
  const { container, unmount } = render(<List />);
  expect(container.textContent).toBe("loading");
  const rows = [
    { id: "a", title: "one" },
    { id: "b", title: "two" },
  ];
  await act(async () => reply(await takeCall("all"), rows));
  expect(container.textContent).toBe("onetwo");
  renders.mockClear();
  await act(async () => {
    await emit(update("a"));
    await reply(await takeCall("all"), [{ id: "a", title: "1" }, rows[1]]);
  });
  expect(container.textContent).toBe("1two");
  expect(renders.mock.calls).toEqual([["1"]]);
  await act(async () => {
    await emit(update("a"));
    await refuse(await takeCall("all"), "busy");
  });
  expect(container.textContent).toBe("busy");
  unmount();
  await emit(update("a"));
  expect(sent).toEqual([]);
});

test("useRow follows its key, also in StrictMode", async () => {
  const { useRow, emit } = await openClient();
  function Title({ id }: { id: string }) {
    const { data, isPending } = useRow(todos, id);
    return isPending ? "loading" : (data?.title ?? "none");
  }
  const app = (id: string) => (
    <StrictMode>
      <Title id={id} />
    </StrictMode>
  );
  const { container, rerender } = render(app("a"));
  await act(async () => reply(await takeCall("get"), { id: "a", title: "one" }));
  // StrictMode subscribed twice, which reads once more.
  await act(async () => reply(await takeCall("get"), { id: "a", title: "one" }));
  expect(container.textContent).toBe("one");
  await act(async () => {
    await emit(update("a"));
    await reply(await takeCall("get"), { id: "a", title: "1" });
  });
  expect(container.textContent).toBe("1");
  rerender(app("b"));
  expect(container.textContent).toBe("loading");
  await act(async () => reply(await takeCall("get")));
  expect(container.textContent).toBe("none");
});

test("usePullState and usePendingWrites", async () => {
  const { syncClient, useSyncClient, usePullState, usePendingWrites, emit } = await openClient();
  function Status() {
    expect(useSyncClient()).toBe(syncClient);
    const { caughtUp } = usePullState(todos);
    return `${caughtUp} ${usePendingWrites()}`;
  }
  const { container } = render(<Status />);
  expect(container.textContent).toBe("false 0");
  await act(async () => {
    await reply(await takeCall("pendingCount"), 2);
    await emit({
      type: "pullProgress",
      collection: "todos",
      state: { ...pullState, caughtUp: true },
    });
  });
  expect(container.textContent).toBe("true 2");
});

test("useLiveQuery follows its deps and its latest query", async () => {
  const { syncClient, useLiveQuery, emit } = await openClient();
  const query = vi.fn<(done: boolean, label: string) => string>(
    (done, label) => `${done} ${label}`,
  );
  function Open({ done, label }: { done: boolean; label: string }) {
    const { data, isPending } = useLiveQuery({
      collections: [todos],
      query: () => query(done, label),
      deps: [done],
    });
    return isPending ? "loading" : data;
  }
  const { container, rerender, unmount } = render(<Open done={false} label="a" />);
  expect(container.textContent).toBe("loading");
  await act(async () => undefined);
  expect(container.textContent).toBe("false a");
  await act(async () => rerender(<Open done={false} label="b" />));
  expect(query).toHaveBeenCalledTimes(1);
  await act(async () => emit(update("a")));
  expect(container.textContent).toBe("false b");
  await act(async () => rerender(<Open done label="b" />));
  expect(container.textContent).toBe("true b");
  unmount();
  await emit(update("a"));
  expect(query).toHaveBeenCalledTimes(3);

  function Every() {
    return useLiveQuery({ query: (client) => String(client === syncClient) }).data;
  }
  const every = render(<Every />);
  await act(async () => undefined);
  expect(every.container.textContent).toBe("true");
});

/** A scoped provider whose content shows the number of its client, new for each one. */
function setupScoped() {
  const createConfig = vi.fn((scope: string) => ({
    database: `${scope}.db`,
    collections: [todos],
  }));
  const { SyncClientProvider, useSyncClient } = createScopedSyncClientReactNative({ createConfig });
  const clients: SyncClient[] = [];
  function Content() {
    const client = useSyncClient();
    if (!clients.includes(client)) clients.push(client);
    return `client ${clients.indexOf(client) + 1}`;
  }
  const provide = (scope: string) => (
    <SyncClientProvider scope={scope} fallback="opening">
      <Content />
    </SyncClientProvider>
  );
  return { createConfig, provide, SyncClientProvider };
}

test("the scoped provider switches clients, and waits for a file to close", async () => {
  const { createConfig, provide } = setupScoped();
  const { container, rerender, unmount } = render(provide("ana"));
  expect(container.textContent).toBe("opening");
  await act(() => opened());
  expect(container.textContent).toBe("client 1");

  rerender(provide("ben"));
  expect(container.textContent).toBe("opening");
  const ben = await take("open");
  const close = await takeCall("close");
  // Back to the first, whose file is still closing. The answer for the second comes too late.
  rerender(provide("ana"));
  await act(() => reply(ben, {}));
  expect(createConfig.mock.calls).toEqual([["ana"], ["ben"]]);
  expect(container.textContent).toBe("opening");
  await act(() => reply(close));
  await act(() => opened());
  expect(createConfig).toHaveBeenLastCalledWith("ana");
  expect(container.textContent).toBe("client 2");
  await reply(await takeCall("close"));
  unmount();
  await reply(await takeCall("close"));
  expect(sent).toEqual([]);
});

test("providers of one scope share its client, also in StrictMode", async () => {
  const { createConfig, provide } = setupScoped();
  const both = (second: ReactNode) => (
    <StrictMode>
      {provide("ana")} {second}
    </StrictMode>
  );
  const { container, rerender, unmount } = render(both(provide("ana")));
  await act(() => opened());
  expect(container.textContent).toBe("client 1 client 1");
  rerender(both(null));
  await act(settle);
  expect(container.textContent).toBe("client 1 ");
  expect(createConfig).toHaveBeenCalledTimes(1);
  expect(sent).toEqual([]);
  unmount();
  await reply(await takeCall("close"));
});

test("a scope that cannot open throws to the error boundary, and can open later", async () => {
  class Boundary extends Component<{ children: ReactNode }> {
    override state = { message: "" };
    static getDerivedStateFromError = ({ message }: Error) => ({ message });
    override render = () => this.state.message || this.props.children;
  }
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { provide } = setupScoped();
  const { container, unmount } = render(<Boundary>{provide("ana")}</Boundary>);
  await act(async () => refuse(await take("open"), "disk full"));
  await act(async () => refuse(await takeCall("close"), "busy"));
  expect(container.textContent).toBe("disk full");
  unmount();
  await settle();

  const again = render(provide("ana"));
  await act(() => opened());
  expect(again.container.textContent).toBe("client 1");

  // The boundary of a scope that is not shown any more hears nothing.
  again.rerender(provide("ben"));
  const ben = await take("open");
  again.rerender(provide("eve"));
  await reply(await takeCall("close"));
  await act(() => refuse(ben, "disk full"));
  await act(async () => reply(await takeCall("close")));
  expect(again.container.textContent).toBe("opening");
});

test("without a fallback, nothing shows while the database opens", async () => {
  const { SyncClientProvider } = setupScoped();
  const { container, unmount } = render(<SyncClientProvider scope="ana">ready</SyncClientProvider>);
  expect(container.textContent).toBe("");
  await act(() => opened());
  expect(container.textContent).toBe("ready");
  unmount();
  await reply(await takeCall("close"));
});

test("scoped hooks reject use outside the provider", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { useSyncClient } = createScopedSyncClientReactNative({
    createConfig: (scope) => ({ database: `${scope}.db`, collections: [todos] }),
  });
  expect(() => renderHook(useSyncClient)).toThrow("useSyncClient must be used within");
});
