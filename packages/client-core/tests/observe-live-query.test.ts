import { expect, test, vi } from "vite-plus/test";
import { createSyncClient } from "../src";
import { observeLiveQuery, type LiveQueryState } from "../src/bindings";
import { clientConfig, makeDb, settle } from "./helpers/storage";

function setup(query: () => unknown) {
  const client = createSyncClient(clientConfig(makeDb()));
  const states: LiveQueryState<unknown>[] = [];
  /** One entry for each tracked run; `changed` stands for a change of what the run read. */
  const runs: { changed: () => void; stop: ReturnType<typeof vi.fn> }[] = [];
  const stop = observeLiveQuery(client, {
    collections: ["todos"],
    query,
    track: (read, changed) => {
      read();
      const run = { changed, stop: vi.fn() };
      runs.push(run);
      return run.stop;
    },
    onState: (state) => states.push(state),
  });
  const write = async () => {
    await client.collections.todos.insert({ id: crypto.randomUUID() });
    await settle();
  };
  return { client, states, runs, stop, write };
}

test("delivers results and failures, and keeps the last result", async () => {
  const query = vi.fn<() => unknown>(async () => "one");
  const { states, write } = setup(query);
  await settle();
  query.mockImplementation(() => {
    throw new Error("sync failure");
  });
  await write();
  query.mockImplementation(async () => Promise.reject("not an error"));
  await write();
  query.mockImplementation(() => "two");
  await write();
  expect(states).toEqual([
    { data: "one", error: undefined, isPending: false },
    { data: "one", error: new Error("sync failure"), isPending: false },
    { data: "one", error: new Error("not an error"), isPending: false },
    { data: "two", error: undefined, isPending: false },
  ]);
});

test("each run replaces what the one before tracked", async () => {
  const { runs, write } = setup(() => "one");
  await settle();
  await write();
  expect(runs).toHaveLength(2);
  expect(runs[0]!.stop).toHaveBeenCalled();
  expect(runs[1]!.stop).not.toHaveBeenCalled();
});

test("a changed input restarts the query and drops the answer on its way", async () => {
  const answers: ((value: string) => void)[] = [];
  const { states, runs } = setup(() => new Promise((resolve) => answers.push(resolve)));
  await settle();
  runs[0]!.changed();
  expect(states).toEqual([{ data: undefined, error: undefined, isPending: true }]);
  expect(runs[0]!.stop).toHaveBeenCalled();
  await settle();
  answers[1]!("new");
  answers[0]!("old");
  await settle();
  expect(states.slice(1)).toEqual([{ data: "new", error: undefined, isPending: false }]);
});

test("stopped before its first run, it runs and tracks nothing", async () => {
  const query = vi.fn(() => "one");
  const { states, runs, stop } = setup(query);
  stop();
  await settle();
  expect(query).not.toHaveBeenCalled();
  expect(runs).toEqual([]);
  expect(states).toEqual([]);
});
