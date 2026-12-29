import { act, cleanup, render } from "@testing-library/react";
import { memo, StrictMode } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  createSyncClient,
  syncCollection,
  useLiveQuery,
  usePendingWrites,
  usePullState,
  useRow,
  useRows,
} from "../src";
import { opened, pullState, refuse, reply, sent, takeCall } from "./native.ts";

interface Todo {
  id: string;
  title: string;
}
const todos = syncCollection<Todo>("todos");

afterEach(cleanup);

async function openClient() {
  const client = createSyncClient({ database: null, collections: [todos] });
  return { client, ...(await opened()) };
}

const update = (recordId: string) => ({
  type: "localChanges" as const,
  changes: [{ type: "update" as const, collection: "todos", recordId, data: {} }],
});

test("useRows renders only the rows that changed", async () => {
  const { client, emit } = await openClient();
  const renders = vi.fn();
  const Item = memo(({ todo }: { todo: Todo }) => {
    renders(todo.title);
    return <li>{todo.title}</li>;
  });
  function List() {
    const { data, isPending, error } = useRows(client, todos);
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
  const { client, emit } = await openClient();
  function Title({ id }: { id: string }) {
    const { data, isPending } = useRow(client, todos, id);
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
  const { client, emit } = await openClient();
  function Status() {
    const { caughtUp } = usePullState(client, todos);
    return `${caughtUp} ${usePendingWrites(client)}`;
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
  const { client, emit } = await openClient();
  const query = vi.fn<(done: boolean, label: string) => string>(
    (done, label) => `${done} ${label}`,
  );
  function Open({ done, label }: { done: boolean; label: string }) {
    const { data, isPending } = useLiveQuery(client, {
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
    return useLiveQuery(client, { query: () => "every" }).data;
  }
  const every = render(<Every />);
  await act(async () => undefined);
  expect(every.container.textContent).toBe("every");
});
