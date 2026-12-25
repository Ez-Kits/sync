/**
 * The WASM engine's transactions across the JavaScript boundary: rollbacks, a transaction
 * that cannot open, pushes acknowledged while pulled batches commit, and a 10k-change pull.
 */
import { describe, expect, test } from "vite-plus/test";
import { Engine, TestHost, pglite, sqljs, type Database, type Row, type Sink } from "./host.ts";

const engines = {
  "sql.js": async () => sqljs(),
  PGlite: pglite,
};

async function setup(db: Database, callbacks: ConstructorParameters<typeof TestHost>[1] = {}) {
  const host = new TestHost(db, callbacks);
  await host.setup();
  const engine = new Engine(
    host,
    JSON.stringify({
      dialect: db.dialect,
      channels: [{ name: "global", collections: ["todos"] }],
    }),
  );
  await engine.initialize();
  return { host, engine };
}

const todo = (id: number, title = "x") => ({
  type: "update",
  collection: "todos",
  data: { id, title },
});

async function write(engine: Engine, host: TestHost, id: number) {
  await engine.appendEvents(
    host,
    JSON.stringify([
      {
        type: "create",
        collection: "todos",
        data: { id, title: "mine" },
        eventId: `e${id}`,
        recordId: `${id}`,
        createdAt: 1,
      },
    ]),
  );
}

describe.each(Object.entries(engines))("%s", (_name, open) => {
  test("a failed batch rolls back the app's rows and the checkpoint", async () => {
    const db = await open();
    const streams: Sink[] = [];
    const { host, engine } = await setup(db, { pull: (_c, sink) => streams.push(sink) });
    engine.start(0);
    await host.idle();
    // The second change has no object to apply: the whole batch fails.
    streams[0]!.commit(
      JSON.stringify([todo(1), { type: "update", collection: "todos", data: null }]),
      JSON.stringify({ todos: "c1" }),
      false,
    );
    await host.idle();
    expect(await host.rows()).toEqual({});
    expect(await engine.checkpoint("todos")).toBeUndefined();
    expect(host.errors).toContain("ez_sync: a change's data must be an object");
    engine.stop(0);
    engine.free();
    await db.close();
  });

  test("a transaction that cannot open fails with the storage's error", async () => {
    const db = await open();
    const { host, engine } = await setup(db);
    const failing: Database = {
      ...db,
      transaction: () => Promise.reject(new Error("database is locked")),
    };
    const broken = new Engine(
      new TestHost(failing),
      JSON.stringify({ dialect: db.dialect, channels: [] }),
    );
    await expect(broken.initialize()).rejects.toBe("database is locked");
    const empty = new Engine(
      new TestHost({ ...db, transaction: () => Promise.resolve() }),
      JSON.stringify({ dialect: db.dialect, channels: [] }),
    );
    await expect(empty.initialize()).rejects.toBe("ez_sync: the transaction ended before it ran");
    broken.free();
    empty.free();
    engine.free();
    void host;
    await db.close();
  });

  test("pushes are acknowledged while pulled batches commit", async () => {
    const db = await open();
    const streams: Sink[] = [];
    const pushed: string[] = [];
    const { host, engine } = await setup(db, {
      async push(events, _clientId, ack) {
        pushed.push(...events.map((event) => event.eventId as string));
        // Pull a batch while this push is in flight.
        streams[0]!.commit(JSON.stringify([todo(1000 + pushed.length)]), "{}", false);
        await ack.acknowledge(events);
        return undefined;
      },
      pull: (_c, sink) => streams.push(sink),
    });
    engine.start(0);
    await host.idle();
    for (let id = 1; id <= 20; id += 1) {
      await write(engine, host, id);
      engine.notifyOutboxChanged(["todos"]);
    }
    await host.idle();
    expect(JSON.parse(await engine.pendingEvents())).toEqual([]);
    expect(pushed.toSorted()).toEqual(Array.from({ length: 20 }, (_, i) => `e${i + 1}`).toSorted());
    const rows = await host.rows();
    expect(Object.keys(rows).filter((key) => Number(key) > 1000).length).toBeGreaterThan(0);
    engine.stop(0);
    engine.free();
    await db.close();
  });

  test("a 10k-change pull commits in chunks", async () => {
    const db = await open();
    const streams: Sink[] = [];
    const committed: Row[] = [];
    const { host, engine } = await setup(db, { pull: (_c, sink) => streams.push(sink) });
    host.remoteCommitted = (eventsJson?: string) => {
      committed.push(...(JSON.parse(eventsJson!) as Row[]));
    };
    engine.start(0);
    await host.idle();
    const changes = Array.from({ length: 10_000 }, (_, i) => todo(i));
    const started = performance.now();
    streams[0]!.commit(JSON.stringify(changes), JSON.stringify({ todos: "c10k" }), false);
    await host.idle();
    const ms = performance.now() - started;
    console.log(`${db.dialect}: 10k-change pull in ${Math.round(ms)} ms`);
    expect(committed).toHaveLength(10_000);
    expect(Object.keys(await host.rows())).toHaveLength(10_000);
    expect(await engine.checkpoint("todos")).toBe("c10k");
    engine.stop(0);
    engine.free();
    await db.close();
  }, 120_000);
});
