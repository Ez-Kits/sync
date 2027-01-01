import { expect, test } from "vite-plus/test";
import { summarizePullState } from "../src/bindings";
import type { CollectionPullState } from "../src";

const state = (
  hasRemoteData: boolean | undefined,
  total: number | undefined,
  done = false,
): CollectionPullState => ({
  available: done,
  caughtUp: done,
  hasRemoteData,
  progress: { pulled: 1, total },
  lastPulledAt: undefined,
});

test("combines every collection, or the requested ones", () => {
  const todos = state(true, 5, true);
  const notes = state(undefined, undefined);
  expect(summarizePullState({ todos, notes })).toEqual({
    available: false,
    caughtUp: false,
    hasRemoteData: true,
    progress: { pulled: 2, total: undefined },
    collections: { todos, notes },
  });
  expect(summarizePullState({ todos, notes }, () => ["todos"])).toEqual(
    summarizePullState({ todos, notes }, ["todos"]),
  );
  expect(summarizePullState({ todos, notes }, () => undefined)).toEqual(
    summarizePullState({ todos, notes }),
  );
  expect(summarizePullState({ todos, notes }, ["todos"])).toEqual({
    available: true,
    caughtUp: true,
    hasRemoteData: true,
    progress: { pulled: 1, total: 5 },
    collections: { todos },
  });
});

test("has no remote data only once every collection answered none", () => {
  const none = state(false, 0);
  expect(summarizePullState({ a: none, b: none }).hasRemoteData).toBe(false);
  expect(summarizePullState({ a: none, b: state(undefined, 0) }).hasRemoteData).toBeUndefined();
});
