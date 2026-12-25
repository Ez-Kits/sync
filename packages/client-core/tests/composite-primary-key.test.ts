import { expect, test, vi } from "vite-plus/test";
import { ChangeBus } from "../src/change-bus";
import { createLocalMutationSink } from "../src/collection/local-mutation";
import {
  primaryFields,
  primaryKeyEntries,
  primaryKeyOf,
  recordIdOf,
} from "../src/collection/primary-key";
import { CollectionRuntime } from "../src/collection/runtime";
import { atomicMemoryStore, makeDb } from "./helpers/storage";
import { fixture } from "./helpers/sync-fixture";

const single = { name: "todos", primaryField: "id" };
const composite = { name: "items", primaryField: ["listId", "position"] };

test("primaryFields lists the key fields in order and rejects empty or repeated ones", () => {
  expect(primaryFields(single)).toEqual(["id"]);
  expect(primaryFields(composite)).toEqual(["listId", "position"]);
  expect(() => primaryFields({ name: "items", primaryField: [] })).toThrow(
    'Collection "items" needs distinct fields in its composite primary key, got [].',
  );
  expect(() => primaryFields({ name: "items", primaryField: ["a", "a"] })).toThrow('got ["a","a"]');
});

test("primaryKeyOf reads the field value, or an object of every key field", () => {
  const row = { id: 1, listId: "l1", position: 2, label: "x" };
  expect(primaryKeyOf(single, row)).toBe(1);
  expect(primaryKeyOf(composite, row)).toEqual({ listId: "l1", position: 2 });
});

test("primaryKeyEntries pairs fields with values and rejects the wrong key shape", () => {
  expect(primaryKeyEntries(single, 1)).toEqual([["id", 1]]);
  expect(() => primaryKeyEntries(single, { id: 1 })).toThrow(
    'Collection "todos" has a single primary field "id": pass its value, not an object.',
  );
  expect(primaryKeyEntries(composite, { listId: "l1", position: 2, extra: true })).toEqual([
    ["listId", "l1"],
    ["position", 2],
  ]);
  expect(() => primaryKeyEntries(composite, "l1")).toThrow(
    'Collection "items" has a composite primary key ["listId","position"]: pass an object of ' +
      "its fields, got string.",
  );
});

test("recordIdOf keeps single keys as strings and encodes composite keys as a JSON array", () => {
  expect(recordIdOf(single, "a")).toBe("a");
  expect(recordIdOf(single, 7)).toBe("7");
  expect(() => recordIdOf(single, undefined)).toThrow(
    'needs a string or number value in its primary field "id", got undefined.',
  );
  expect(recordIdOf(composite, { position: 2, listId: "l1" })).toBe('["l1",2]');
  expect(() => recordIdOf(composite, null)).toThrow("pass an object of its fields, got null.");
  expect(() => recordIdOf(composite, { listId: "l1" })).toThrow(
    'needs a string or number value in its primary field "position", got undefined.',
  );
});

test("collection runtime writes composite keys to the outbox", async () => {
  const store = atomicMemoryStore();
  const db = makeDb(undefined, store);
  const runtime = new CollectionRuntime(
    { ...composite, adapterConfig: {} } as never,
    {
      resolve: async () => ({ dbAdapter: db, mutations: createLocalMutationSink(db, store) }),
    },
    new ChangeBus(),
  );
  await runtime.insert({ listId: "l1", position: 1, label: "a" } as never);
  await runtime.update({ listId: "l1", position: 1, label: "b" } as never);
  await runtime.delete({ listId: "l1", position: 1 } as never);
  await expect(runtime.update({ listId: "l1", label: "c" } as never)).rejects.toThrow(
    'primary field "position", got undefined',
  );
  const pending = await store.getPendingEvents("items");
  expect(pending.map(({ recordId }) => recordId)).toEqual(['["l1",1]', '["l1",1]', '["l1",1]']);
  expect(pending[2]).toMatchObject({ type: "delete", data: { id: { listId: "l1", position: 1 } } });
});

test("sync matches pulled composite events to pending writes and reads them by key", async () => {
  const resolveConflict = vi.fn(() => "local" as const);
  const f = fixture("global", {
    collections: [{ ...composite, adapterConfig: {} }],
    resolveConflict,
  });
  const local = { listId: "l1", position: 1, label: "local" };
  f.db.getOptional.mockResolvedValue(local as never);
  await f.ready;
  await f.store.appendEvents([
    {
      id: "pending-9",
      type: "update",
      collection: "items",
      recordId: '["l1",1]',
      data: local,
      createdAt: 1,
    },
  ]);
  f.holdPushes();
  await f.start();
  await vi.waitFor(() => expect(f.streams).toHaveLength(1));

  const update = {
    type: "update",
    collection: "items",
    data: { listId: "l1", position: 1, label: "remote" },
  };
  const deletion = { type: "delete", collection: "items", id: { listId: "l1", position: 1 } };
  const other = { type: "delete", collection: "items", id: { listId: "l1", position: 2 } };
  f.streams[0]!.options.commitChanges({ changes: [update, deletion, other], checkpoint: {} });
  await vi.waitFor(() => expect(f.db.delete).toHaveBeenCalled());
  expect(f.db.getOptional).toHaveBeenCalledWith("items", { listId: "l1", position: 1 });
  expect(resolveConflict).toHaveBeenCalledTimes(2);
  expect(resolveConflict).toHaveBeenNthCalledWith(1, { remote: update, local });
  // Only the record without pending writes is deleted.
  expect(f.db.delete).toHaveBeenCalledExactlyOnceWith("items", { listId: "l1", position: 2 });
  f.dispose();
});
