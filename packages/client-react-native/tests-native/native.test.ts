import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { startServer } from "../../sync-durable-object/tests-native/server.ts";
import * as sync from "../src";
import * as syncDrizzle from "../src/drizzle.ts";
import { connect } from "../tests/expo-sqlite.ts";
import { runChecks, runDatabaseChecks, until } from "../tests-e2e/checks.ts";
import { engine, stopEngine } from "./engine.ts";

vi.stubGlobal("__DEV__", false);
vi.mock("react-native", async () => {
  const { nativeModule } = await import("./engine.ts");
  return {
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    TurboModuleRegistry: { get: () => nativeModule },
  };
});

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  server = await startServer();
});
afterAll(() => {
  server.stop();
  stopEngine();
});

test("does on the real engine what it does on a phone", () => runChecks(sync));

test("keeps rows in tables, and in the app's own database", () =>
  runDatabaseChecks(sync, syncDrizzle, connect));

test("two devices sync through the real Durable Object", async () => {
  const user = `react-native-${crypto.randomUUID()}`;
  const todos = sync.syncCollection<{ id: string; title: string; done?: number }>("todos");
  let calls = 0;
  const device = () =>
    sync.createSyncClient({
      database: null,
      collections: [todos],
      servers: [
        sync.durableObject({
          url: server.url,
          token: async () => {
            // The first token cannot be had: the client tries again.
            if (calls++ === 0) throw new Error("signed out");
            return `${user}:${Date.now() + 600_000}`;
          },
        }),
      ],
    });
  const phone = device();
  const failure = until<sync.SyncEvent>(
    (listener) => phone.subscribe(listener),
    ({ type }) => type === "failed",
    "a failure",
  );
  const stop = phone.syncWhileVisible();
  expect(await failure).toMatchObject({ reason: expect.stringContaining("signed out") });
  await phone.collection(todos).insert({ id: "a", title: "from the phone" });

  const tablet = device();
  tablet.start();
  const row = await until<{ title: string } | undefined>(
    (listener) => tablet.collection(todos).observeRow("a", listener),
    (found) => found !== undefined,
    "the todo on the tablet",
  );
  expect(row).toEqual({ id: "a", title: "from the phone", done: 0 });
  stop();
  await Promise.all([phone.close(), tablet.close()]);
});

test("opens the same file again after the app reloaded its JavaScript", async () => {
  const todos = sync.syncCollection<{ id: string }>("todos");
  const open = () => sync.createSyncClient({ database: "reload.db", collections: [todos] });
  await open().collection(todos).insert({ id: "a" });
  await expect(open().ready).rejects.toThrow("already open");
  engine.stdin!.write("reload\n");
  expect(await open().collection(todos).all()).toEqual([{ id: "a" }]);
});
