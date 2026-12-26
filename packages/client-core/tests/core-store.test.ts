import { expect, test, vi } from "vite-plus/test";
import type { DBQuery } from "../src/db-storage";
import { createLocalChangeStore } from "../src/local-change-store/store";
import { atomicMemoryStore, fakeDBStorage } from "./helpers/storage";

test("the core store skips empty writes and removes skipped events by key", async () => {
  const store = atomicMemoryStore();
  const event = { type: "update", collection: "todos", data: { id: "1" } };
  await store.upsertSkippedRemoteEvent({ collection: "todos", recordId: "1", event });
  await store.upsertSkippedRemoteEvent({ collection: "todos", recordId: "2", event });
  const exec = vi.spyOn(store.database, "exec");
  await store.appendEvents([]);
  await store.removeSkippedRemoteEvents([]);
  expect(exec).not.toHaveBeenCalled();
  await store.removeSkippedRemoteEvents([{ collection: "todos", recordId: "1" }]);
  expect((await store.getSkippedRemoteEvents()).map((entry) => entry.recordId)).toEqual(["2"]);
});

test("the core store reads 64-bit integers that the database returns as bigint", async () => {
  const storage = fakeDBStorage();
  const exec = storage.exec.getMockImplementation()!;
  // As PGlite returns int8 columns.
  storage.exec.mockImplementation(async (query: DBQuery) => {
    const { rows } = await exec(query);
    return {
      rows: rows.map((row) =>
        (row as unknown[]).map((cell) => (typeof cell === "number" ? BigInt(cell) : cell)),
      ),
    };
  });
  const store = createLocalChangeStore(storage);
  await store.initialize();
  await store.upsertRevision({ collection: "todos", recordId: "1", rev: 7 });
  expect(await store.getRevision({ collection: "todos", recordId: "1" })).toBe(7);
});
