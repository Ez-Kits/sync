import { EventEmitter } from "node:events";
import { DBStorageWorkerError, type DBEngine, type DBStorage } from "@ez-kits/sync-client-core";
import { openBetterSqlite3Engine } from "@ez-kits/sync-client-storage-better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createElectronDBStorage } from "../src";
import { isLocalPage, serveElectronDBStorage } from "../src/main";
import { CONNECT_CHANNEL } from "../src/protocol";

// The main process and its windows, in this process. tests-e2e runs the real ones.
const ipcMain = vi.hoisted(() => ({}) as EventEmitter);
vi.mock("electron", () => ({ ipcMain }));
Object.assign(ipcMain, EventEmitter.prototype);

/** A `MessagePortMain` around a port of this process. */
class FakePortMain extends EventEmitter {
  constructor(private readonly port: MessagePort) {
    super();
    port.onmessage = ({ data }) => this.emit("message", { data });
    port.addEventListener("close", () => this.emit("close"));
  }
  start() {}
  postMessage = vi.fn((message: unknown) => this.port.postMessage(message));
  close = vi.fn(() => this.port.close());
}

let ports: FakePortMain[];
let key: string;
let stop: (() => void) | undefined;
let storages: DBStorage[];

beforeEach(() => {
  ports = [];
  storages = [];
  key = crypto.randomUUID();
  connectWindows();
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(storages.map((storage) => storage.close()));
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

/** Leave a storage whose port is closed out of the cleanup: closing it would wait forever. */
const forget = () => storages.shift();

/** Do what the preload script does for a page in `frame`. */
function connectWindows(frame: unknown = { url: "app://todo/index.html", parent: null }) {
  vi.stubGlobal("window", {
    postMessage: (channel: string, _origin: string, [port]: [MessagePort]) => {
      const main = new FakePortMain(port);
      ports.push(main);
      ipcMain.emit(channel, { ports: [main], senderFrame: frame });
    },
  });
}

function createStorage(options: Parameters<typeof createElectronDBStorage>[0] = {}) {
  const storage = createElectronDBStorage({ key, ...options });
  storages.push(storage);
  return storage;
}

const select = (sql: string) => ({ sql, params: [], method: "all" as const });

test("windows share one database, opened by the main process", async () => {
  let engine: DBEngine | undefined;
  const open = vi.fn(async () => (engine = await openBetterSqlite3Engine()));
  stop = serveElectronDBStorage(open);

  const leader = createStorage();
  await leader.ready;
  const follower = createStorage();
  await follower.ready;
  expect([leader.role, follower.role]).toEqual(["leader", "follower"]);
  expect(leader.dialect).toBe("sqlite");

  await follower.exec(select("CREATE TABLE t (id)"));
  await follower.transaction((tx) => tx.exec(select("INSERT INTO t VALUES (1)")));
  expect((await leader.exec(select("SELECT id FROM t"))).rows).toEqual([[1]]);
  expect(open).toHaveBeenCalledExactlyOnceWith({ key }, { signal: expect.any(AbortSignal) });
  expect(engine).toBeDefined();
});

test("a window that goes away hands the lead over", async () => {
  stop = serveElectronDBStorage({ open: () => openBetterSqlite3Engine() });
  const leader = createStorage();
  await leader.ready;
  const follower = createStorage({ dialect: "postgres" });
  await follower.ready;
  expect(follower.dialect).toBe("postgres");

  const sent = ports[0]!.postMessage.mock.calls.length;
  ports[0]!.close();
  await vi.waitFor(() => expect(follower.role).toBe("leader"));
  // Nothing is sent to a window that is gone.
  expect(ports[0]!.postMessage).toHaveBeenCalledTimes(sent);
  forget();
});

test("closing the storage disconnects the window", async () => {
  stop = serveElectronDBStorage({ open: () => openBetterSqlite3Engine() });
  const storage = createStorage();
  await storage.ready;
  await storage.close();
  const closed = vi.fn();
  ports[0]!.on("close", closed);
  await vi.waitFor(() => expect(closed).toHaveBeenCalled());
});

test("stopping closes the engine and every port", async () => {
  const close = vi.fn(async () => {});
  const stopServing = serveElectronDBStorage({
    open: async () => ({ exec: async () => ({ rows: [] }), close }),
  });
  await createStorage().ready;
  stopServing();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(ports[0]!.close).toHaveBeenCalled();
  expect(ipcMain.listenerCount(CONNECT_CHANNEL)).toBe(0);
  forget();
});

test.each([
  ["a remote page", { url: "https://example.com/", parent: null }],
  ["an iframe", { url: "app://todo/frame.html", parent: {} }],
  ["a page that is already gone", null],
])("refuses %s", async (_name, frame) => {
  const open = vi.fn();
  stop = serveElectronDBStorage({ open });
  connectWindows(frame);
  await expect(createStorage().ready).rejects.toThrow("This page may not use the database");
  expect(open).not.toHaveBeenCalled();
  forget();
});

test("the app can choose which pages to trust", async () => {
  const isTrusted = vi.fn(() => true);
  const frame = { url: "https://example.com/", parent: null };
  stop = serveElectronDBStorage({ open: () => openBetterSqlite3Engine() }, { isTrusted });
  connectWindows(frame);
  await createStorage().ready;
  expect(isTrusted).toHaveBeenCalledExactlyOnceWith(frame);
});

test("ignores a connection without a port", () => {
  stop = serveElectronDBStorage({ open: () => openBetterSqlite3Engine() });
  expect(() => ipcMain.emit(CONNECT_CHANNEL, { ports: [] })).not.toThrow();
});

test("reports a missing preload script", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { postMessage: () => {} });
  const storage = createElectronDBStorage();
  const failed = expect(storage.ready).rejects.toThrow("Load the `preload` entry");
  await vi.advanceTimersByTimeAsync(10_000);
  await failed;
  await expect(storage.exec(select("SELECT 1"))).rejects.toBeInstanceOf(DBStorageWorkerError);
});

test.each([
  ["file:///app/index.html", true],
  ["app://todo/index.html", true],
  ["http://localhost:5173/", true],
  ["https://127.0.0.1/", true],
  ["http://[::1]:5173/", true],
  ["https://example.com/", false],
  ["http://localhost.example.com/", false],
  ["about:blank", false],
  ["data:text/html,hi", false],
  ["blob:https://example.com/1", false],
  ["", false],
])("isLocalPage(%s) is %s", (url, expected) => {
  expect(isLocalPage({ url })).toBe(expected);
});
