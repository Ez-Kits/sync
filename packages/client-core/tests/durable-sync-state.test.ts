import { expect, test, vi } from "vite-plus/test";
import { fixture, settle, type Row } from "./helpers/sync-fixture";

/** A checkpoint that is not plain JSON, like a Firestore `Timestamp`. */
class Stamp {
  constructor(readonly millis: number) {}
}
const stampSerializer = {
  serialize: (stamp: Stamp) => String(stamp.millis),
  deserialize: (value: string) => new Stamp(Number(value)),
};

const localEvent = (id: string, data: Row) => ({
  id,
  type: "update" as const,
  collection: "todos",
  recordId: String(data.id),
  data,
  createdAt: 1,
});
const echo = (title: string, updatedAt: number) => ({
  type: "update" as const,
  collection: "todos",
  data: { id: 1, title, updatedAt },
});

for (const scope of ["global", "collection"] as const) {
  /** A handler whose checkpoints are `Stamp`s. */
  const dbFixture = () => fixture(scope, { checkpointSerializer: () => stampSerializer });

  test(`${scope}: a DB checkpoint is saved inside the pull transaction, with its rows`, async () => {
    const f = dbFixture();
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    expect(f.streams[0]!.options.checkpoint).toEqual(scope === "global" ? {} : undefined);
    f.streams[0]!.options.commitChanges({
      changes: [{ type: "create", collection: "todos", data: { id: 1, title: "one" } }],
      checkpoint: { todos: new Stamp(5) },
    });
    await vi.waitFor(async () => expect(await f.store.getCheckpoint("todos")).toBe("5"));
    expect(f.db.transaction).toHaveBeenCalledOnce();
    expect(f.rows.get("1")).toEqual({ id: 1, title: "one" });

    // The next stream resumes from it.
    f.stop();
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(2));
    expect(f.streams[1]!.options.checkpoint).toEqual({ todos: new Stamp(5) });
    f.stop();
  });

  test(`${scope}: a failed pull transaction saves no DB checkpoint`, async () => {
    const f = dbFixture();
    await f.setCheckpoint("1");
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    const failure = new Error("disk full");
    f.db.insert.mockRejectedValueOnce(failure);
    f.streams[0]!.options.commitChanges({
      changes: [{ type: "create", collection: "todos", data: { id: 1, title: "one" } }],
      checkpoint: { todos: new Stamp(5) },
    });
    await vi.waitFor(() => expect(f.onSyncError).toHaveBeenCalledWith(failure));
    expect(await f.store.getCheckpoint("todos")).toBe("1");
    // The stream resubscribes from the checkpoint that was committed.
    await vi.waitFor(() => expect(f.streams).toHaveLength(2));
    expect(f.streams[1]!.options.checkpoint).toEqual({ todos: new Stamp(1) });
    f.stop();
  });

  test(`${scope}: a batch without changes saves its DB checkpoint in a transaction`, async () => {
    const f = dbFixture();
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    f.streams[0]!.options.commitChanges({ changes: [], checkpoint: { todos: new Stamp(7) } });
    await vi.waitFor(async () => expect(await f.store.getCheckpoint("todos")).toBe("7"));
    expect(f.db.transaction).toHaveBeenCalledOnce();
    f.stop();
  });

  test(`${scope}: a reset database resumes from no checkpoint, whatever survives elsewhere`, async () => {
    const f = dbFixture();
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    f.streams[0]!.options.commitChanges({ changes: [], checkpoint: { todos: new Stamp(9) } });
    await vi.waitFor(async () => expect(await f.store.getCheckpoint("todos")).toBe("9"));
    f.stop();

    // The database is gone (a new in-memory storage, a cleared IndexedDB, a logout): the
    // checkpoint went with it, so the next pull starts over and fetches every record again.
    const g = dbFixture();
    await g.start();
    await vi.waitFor(() => expect(g.streams).toHaveLength(1));
    expect(g.streams[0]!.options.checkpoint).toEqual(scope === "global" ? {} : undefined);
    g.stop();
  });

  test(`${scope}: a checkpoint written in a rolled back pull transaction is not kept`, async () => {
    const f = dbFixture();
    await f.setCheckpoint("1");
    const transaction = f.db.transaction.getMockImplementation()!;
    const failure = new Error("commit failed");
    const written: Array<string | undefined> = [];
    // The commit fails after the batch ran: the transaction rolls back what it wrote.
    f.db.transaction.mockImplementationOnce(async (fn) =>
      transaction(async (tx: any, context: any) => {
        await fn(tx, context);
        const { rows } = await context.sql.exec({
          sql: "SELECT value FROM ez_sync_checkpoints WHERE collection = 'todos'",
          params: [],
          method: "all",
          rowMode: "array",
        });
        written.push(rows[0][0]);
        throw failure;
      }),
    );
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    f.streams[0]!.options.commitChanges({ changes: [], checkpoint: { todos: new Stamp(5) } });
    await vi.waitFor(() => expect(f.onSyncError).toHaveBeenCalledWith(failure));
    expect(written).toEqual(["5"]);
    expect(await f.store.getCheckpoint("todos")).toBe("1");
    await vi.waitFor(() => expect(f.streams).toHaveLength(2));
    expect(f.streams[1]!.options.checkpoint).toEqual({ todos: new Stamp(1) });
    f.stop();
  });

  test(`${scope}: a skipped remote event is stored in the pull transaction and survives a reload`, async () => {
    const f = fixture(scope);
    await f.writeLocally(localEvent("e1", { id: 1, title: "local" }));
    // The first handler never sees its push acknowledged.
    f.adapter.push.mockImplementation(() => new Promise(() => {}));
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    f.streams[0]!.options.commitChanges({
      changes: [echo("local", 100)],
      checkpoint: { todos: "c1" },
    });
    await vi.waitFor(async () => expect(await f.checkpoint()).toBe("c1"));
    expect(await f.store.getSkippedRemoteEvents()).toEqual([
      { collection: "todos", recordId: "1", event: echo("local", 100) },
    ]);
    expect(f.rows.get("1")).toEqual({ id: 1, title: "local" });

    // A reload (or a new leader) before the acknowledgement: a new handler pushes e1 again.
    f.reload();
    f.adapter.push.mockImplementation(async ({ events, commitChanges }: any) => {
      await commitChanges({ events });
    });
    await f.start();
    await vi.waitFor(() =>
      expect(f.rows.get("1")).toEqual({ id: 1, title: "local", updatedAt: 100 }),
    );
    expect(await f.store.getSkippedRemoteEvents()).toEqual([]);
    expect(await f.store.getPendingEvents()).toEqual([]);
    expect(f.onRemoteChangesCommitted).toHaveBeenCalledExactlyOnceWith([echo("local", 100)]);
    expect(f.published.at(-1)).toEqual([echo("local", 100)]);
    f.stop();
  });

  test(`${scope}: a remote delete skipped before a reload is applied by the acknowledgement`, async () => {
    const f = fixture(scope);
    await f.writeLocally(localEvent("e1", { id: 1, title: "local" }));
    f.adapter.push.mockImplementation(() => new Promise(() => {}));
    await f.start();
    await vi.waitFor(() => expect(f.streams).toHaveLength(1));
    const remoteDelete = { type: "delete", collection: "todos", id: 1, deletedAt: 5 };
    f.streams[0]!.options.commitChanges({ changes: [remoteDelete], checkpoint: {} });
    await vi.waitFor(async () => expect(await f.store.getSkippedRemoteEvents()).toHaveLength(1));
    f.reload();
    f.adapter.push.mockImplementation(async ({ events, commitChanges }: any) => {
      await commitChanges({ events });
    });
    await f.start();
    await vi.waitFor(() => expect(f.rows.has("1")).toBe(false));
    expect(f.onRemoteChangesCommitted).toHaveBeenCalledExactlyOnceWith([remoteDelete]);
    await settle();
    f.stop();
  });
}
