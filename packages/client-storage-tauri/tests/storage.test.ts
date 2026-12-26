import type { DBEngine, DBQuery, DBStorage } from "@ez-kits/sync-client-core";
import {
  type BetterSqlite3Engine,
  openBetterSqlite3Engine,
} from "@ez-kits/sync-client-storage-better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createTauriDBStorage, openTauriEngine, type TauriDBStorageOptions } from "../src";

// The plugin, with sessions as in crates/tauri-plugin-ezsync/src/databases.rs. tests-e2e runs
// the real one.
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

let sessions: BetterSqlite3Engine[];
let storages: DBStorage[];
let filename: string;

beforeEach(() => {
  sessions = [];
  storages = [];
  filename = `${crypto.randomUUID()}.db`;
  invoke.mockReset().mockImplementation(async (command: string, args: any) => {
    switch (command) {
      case "plugin:ezsync|open":
        return sessions.push(await openBetterSqlite3Engine()) - 1;
      case "plugin:ezsync|exec":
        try {
          return await sessions[args.session]!.exec(args.query);
        } catch (error) {
          // Rust errors arrive as their text.
          // eslint-disable-next-line no-throw-literal
          throw (error as Error).message;
        }
      case "plugin:ezsync|close":
        return sessions[args.session]!.close();
    }
  });
});

afterEach(() => Promise.all(storages.map((storage) => storage.close())));

function createStorage(options: Partial<TauriDBStorageOptions> = {}) {
  const storage = createTauriDBStorage({ filename, ...options });
  storages.push(storage);
  return storage;
}

const calls = (command: string) =>
  invoke.mock.calls.filter(([name]) => name === `plugin:ezsync|${command}`).map(([, args]) => args);

const query = (sql: string, params: unknown[] = []): DBQuery => ({ sql, params, method: "all" });

test("the engine passes statements and values to the plugin", async () => {
  const engine = await openTauriEngine({ filename });
  expect(calls("open")).toEqual([{ filename }]);

  await engine.exec({ ...query("CREATE TABLE t (id, bytes)"), method: "run" });
  invoke.mockResolvedValueOnce({ rows: [], affectedRows: 1 });
  const insert = { ...query("INSERT INTO t VALUES (?1, ?2)", [undefined, Uint8Array.of(1)]) };
  expect(await engine.exec({ ...insert, method: "run" })).toEqual({ rows: [], affectedRows: 1 });
  expect(calls("exec").at(-1)).toEqual({
    session: 0,
    query: { sql: insert.sql, params: [null, { blob: [1] }], method: "run" },
  });

  invoke.mockResolvedValueOnce({ rows: [[1, { blob: [1] }]] });
  expect(await engine.exec(query("SELECT * FROM t"))).toEqual({ rows: [[1, Uint8Array.of(1)]] });
  invoke.mockResolvedValueOnce({ rows: [{ id: 1, bytes: { blob: [1] } }] });
  expect(await engine.exec({ ...query("SELECT * FROM t"), rowMode: "object" })).toEqual({
    rows: [{ id: 1, bytes: Uint8Array.of(1) }],
  });

  await expect(engine.exec(query("SELECT nope"))).rejects.toThrow("no such column: nope");
  await engine.close();
  expect(calls("close")).toEqual([{ session: 0 }]);
});

test("windows share the file that the leading one opened", async () => {
  const migrate = vi.fn(async (engine: DBEngine) => {
    await engine.exec({ ...query("CREATE TABLE t (id)"), method: "run" });
  });
  const leader = createStorage({ migrate });
  await leader.ready;
  const follower = createStorage({ migrate });
  await follower.ready;
  expect([leader.role, follower.role]).toEqual(["leader", "follower"]);
  expect([leader.key, leader.dialect]).toEqual([filename, "sqlite"]);

  await follower.transaction((tx) => tx.exec(query("INSERT INTO t VALUES (1)")));
  expect((await leader.exec(query("SELECT id FROM t"))).rows).toEqual([[1]]);
  expect(migrate).toHaveBeenCalledOnce();

  await leader.close();
  await vi.waitFor(() => expect(follower.role).toBe("leader"));
  expect(calls("open")).toHaveLength(2);
});

test("a failed migration closes the database and is reported", async () => {
  const storage = createStorage({
    key: "custom",
    migrate: () => {
      throw new Error("bad migration");
    },
  });
  expect(storage.key).toBe("custom");
  await expect(storage.ready).rejects.toThrow("bad migration");
  expect(calls("close")).toEqual([{ session: 0 }]);
});

test("the plugin's refusal is reported as an error", async () => {
  invoke.mockRejectedValueOnce("`../app.db` is not a file name");
  await expect(createStorage().ready).rejects.toThrow("is not a file name");
});

test("destroy deletes the database through the plugin", async () => {
  const storage = createStorage();
  await storage.ready;
  await storage.destroy!();
  expect(calls("close")).toHaveLength(1);
  expect(calls("destroy")).toEqual([{ filename }]);
});
