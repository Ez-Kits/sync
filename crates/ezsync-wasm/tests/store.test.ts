/**
 * The store (`Store` in `src/lib.rs`) on sql.js and PGlite: what the conformance scenarios
 * do not reach, such as concurrent initialization and upgrades of older databases.
 */
import { describe, expect, test } from "vite-plus/test";
import { Store, appendEvents, pglite, sqljs, type Database, type Dialect } from "./host.ts";

const json = (value: unknown) =>
  JSON.stringify(value, (_key, cell) => (typeof cell === "bigint" ? Number(cell) : cell));

/** The store's view of `query`: statements and rows as JSON. */
const sqlOf = (query: Database["query"]) => ({
  query: async (sql: string, paramsJson: string) =>
    json(await query(sql, JSON.parse(paramsJson) as unknown[])),
});

const event = (id: string, createdAt: number, recordId = "a") => ({
  id,
  type: "update",
  collection: "todos",
  data: { id: recordId, title: id },
  recordId,
  createdAt,
});

const APPLIED_EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;

async function open(dialect: Dialect) {
  const db = dialect === "sqlite" ? sqljs() : await pglite();
  const store = new Store(dialect);
  const sql = sqlOf(db.query);
  /** `store.initialize` in a transaction of its own, as the client runs it. */
  const initialize = () => db.transaction((query) => store.initialize(sqlOf(query)));
  const pending = async (scope?: unknown) =>
    (
      JSON.parse(
        await store.pendingEvents(sql, scope === undefined ? undefined : JSON.stringify(scope)),
      ) as { id: string }[]
    ).map(({ id }) => id);
  return { db, store, sql, initialize, pending };
}

for (const dialect of ["sqlite", "postgres"] as const) {
  describe(dialect === "sqlite" ? "sql.js" : "PGlite", () => {
    test("events of the same millisecond come back in insertion order", async () => {
      const { db, store, sql, initialize, pending } = await open(dialect);
      await initialize();
      // Random UUIDs sort arbitrarily: ids that sort backwards must not reorder the writes.
      await appendEvents(store, sql, JSON.stringify([event("z", 5)]));
      await appendEvents(store, sql, JSON.stringify([event("m", 5), event("b", 5, "b")]));
      await appendEvents(store, sql, JSON.stringify([event("a", 5)]));
      expect(await pending()).toEqual(["z", "m", "b", "a"]);
      expect(await pending("todos")).toEqual(["z", "m", "b", "a"]);
      // What the client counts: ids and collections only.
      const keys = JSON.parse(await store.pendingKeys(sql)) as { id: string }[];
      expect(keys.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
        ["a", "b", "m", "z"].map((id) => ({ id, collection: "todos" })),
      );
      // `seq` stays internal: events read back have the stored fields only.
      const recordA = await store.pendingEvents(
        sql,
        JSON.stringify({ collection: "todos", recordId: "a" }),
      );
      expect(JSON.parse(recordA)).toEqual([event("z", 5), event("m", 5), event("a", 5)]);
      store.free();
      await db.close();
    });

    test("initialize creates the tables once, and later calls change nothing", async () => {
      const { db, store, sql, initialize, pending } = await open(dialect);
      // Several contexts initialize together; their transactions run one after the other.
      await Promise.all([initialize(), initialize()]);
      expect(await db.query("SELECT key, value FROM ez_sync_meta", [])).toEqual([
        ["schema_version", 6],
      ]);
      await appendEvents(store, sql, JSON.stringify([event("pending", 1)]));
      await initialize();
      expect(await pending()).toEqual(["pending"]);
      store.free();
      await db.close();
    });

    test("a version 4 database gets the revisions table, loses the dirty-record table and keeps its data", async () => {
      const { db, store, sql, initialize, pending } = await open(dialect);
      await initialize();
      await appendEvents(store, sql, JSON.stringify([event("pending", 1)]));
      await db.query("DROP TABLE ez_sync_revisions", []);
      await db.query("CREATE TABLE ez_sync_dirty_records (collection TEXT)", []);
      await db.query("UPDATE ez_sync_meta SET value = 4 WHERE key = 'schema_version'", []);

      await initialize();
      await expect(db.query("SELECT 1 FROM ez_sync_dirty_records", [])).rejects.toThrow();
      await store.upsertRevision(sql, "todos", "a", 2);
      expect(await store.revision(sql, "todos", "a")).toBe(2);
      expect(await pending()).toEqual(["pending"]);
      expect(await db.query("SELECT key, value FROM ez_sync_meta", [])).toEqual([
        ["schema_version", 6],
      ]);
      store.free();
      await db.close();
    });

    test("applied events outlive their acknowledgement until pruned", async () => {
      const { db, store, sql, initialize } = await open(dialect);
      await initialize();
      await appendEvents(store, sql, JSON.stringify([event("old", 1), event("kept", 2)]));
      expect(await store.hasAppliedEvent(sql, "unknown")).toBe(false);
      await store.deleteEvents(sql, ["old", "kept"]);
      expect(await store.hasAppliedEvent(sql, "old")).toBe(true);

      // Only records older than the retention, counted from the newest appended event, go.
      const newest = event("new", 2 + APPLIED_EVENT_RETENTION_MS);
      await appendEvents(store, sql, JSON.stringify([newest]));
      expect(await store.hasAppliedEvent(sql, "old")).toBe(false);
      expect(await store.hasAppliedEvent(sql, "kept")).toBe(true);
      expect(await store.hasAppliedEvent(sql, "new")).toBe(true);
      store.free();
      await db.close();
    });
    test("revisions are kept per record and replaced", async () => {
      const { db, store, sql, initialize } = await open(dialect);
      await initialize();
      expect(await store.revision(sql, "todos", "a")).toBeUndefined();
      await store.upsertRevision(sql, "todos", "a", 2);
      await store.upsertRevision(sql, "users", "a", 9);
      await store.upsertRevision(sql, "todos", "a", 3);
      expect(await store.revision(sql, "todos", "a")).toBe(3);
      expect(await store.revision(sql, "users", "a")).toBe(9);
      expect(await store.revision(sql, "todos", "b")).toBeUndefined();
      store.free();
      await db.close();
    });

    test("removing a collection's revisions keeps the records with pending events", async () => {
      const { db, store, sql, initialize } = await open(dialect);
      await initialize();
      await store.upsertRevision(sql, "todos", "a", 1);
      await store.upsertRevision(sql, "todos", "b", 2);
      await store.upsertRevision(sql, "users", "a", 3);
      const pending = { type: "update", data: { id: "x" }, createdAt: 1 };
      await appendEvents(
        store,
        sql,
        JSON.stringify([
          { id: "e1", collection: "todos", recordId: "b", ...pending },
          // Pending in another collection: does not keep `todos`' record of the same id.
          { id: "e2", collection: "users", recordId: "a", ...pending },
        ]),
      );

      await store.removeRevisions(sql, "todos");
      expect(await store.revision(sql, "todos", "a")).toBeUndefined();
      expect(await store.revision(sql, "todos", "b")).toBe(2);
      expect(await store.revision(sql, "users", "a")).toBe(3);
      store.free();
      await db.close();
    });

    test("checkpoints and skipped remote events are replaced, scoped and removed", async () => {
      const { db, store, sql, initialize } = await open(dialect);
      await initialize();
      expect(await store.checkpoint(sql, "todos")).toBeUndefined();
      await store.saveCheckpoint(sql, "todos", "c1");
      await store.saveCheckpoint(sql, "users", "u1");
      await store.saveCheckpoint(sql, "todos", "c2");
      expect(await store.checkpoint(sql, "todos")).toBe("c2");
      await store.saveCheckpoint(sql, "todos", undefined);
      expect(await store.checkpoint(sql, "todos")).toBeUndefined();
      expect(await store.checkpoint(sql, "users")).toBe("u1");

      const update = (recordId: string, title: string, collection = "todos") => ({
        collection,
        recordId,
        event: { type: "update", collection, data: { id: recordId, title, n: 1.5 } },
      });
      const skipped = async (scope?: unknown) =>
        JSON.parse(
          await store.skippedEvents(sql, scope === undefined ? undefined : JSON.stringify(scope)),
        ) as unknown[];
      for (const entry of [
        update("a", "first"),
        update("a", "second"),
        update("b", "other"),
        update("a", "user", "users"),
      ]) {
        await store.upsertSkippedEvent(sql, JSON.stringify(entry));
      }
      expect(await skipped({ collection: "todos", recordId: "a" })).toEqual([
        update("a", "second"),
      ]);
      expect(await skipped("todos")).toHaveLength(2);
      await store.removeSkippedEvents(
        sql,
        JSON.stringify([
          { collection: "todos", recordId: "a" },
          { collection: "todos", recordId: "b" },
        ]),
      );
      expect(await skipped()).toEqual([update("a", "user", "users")]);
      store.free();
      await db.close();
    });

    test("a failed statement rejects with the database's own error", async () => {
      const { db, store, initialize } = await open(dialect);
      await initialize();
      class DiskFull extends Error {}
      const errors = Array.from({ length: 20 }, (_, index) => new DiskFull(`disk full ${index}`));
      for (const error of errors) {
        const failing = { query: () => Promise.reject(error) };
        await expect(store.pendingKeys(failing)).rejects.toBe(error);
      }
      // A rejection that is not an Error comes back as one, with its text.
      await expect(store.pendingKeys({ query: () => Promise.reject("gone") })).rejects.toBe("gone");
      await expect(store.pendingKeys({ query: () => Promise.reject(1) })).rejects.toBe(1);
      store.free();
      await db.close();
    });
  });
}
