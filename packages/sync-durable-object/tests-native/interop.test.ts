/**
 * The release gate of the native crate: a TypeScript client (the browser package, here on
 * Node with sql.js) and the native Rust client (`crates/ezsync/examples/durable_object.rs`)
 * sync todos through the real Durable Object, served by `wrangler dev` from `tests-e2e`.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createLocalDBStorage, createSyncClient } from "@ez-kits/sync-client-core";
import { openSqlJsEngine } from "@ez-kits/sync-client-storage-sqljs/worker";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { createDurableObjectSyncAdapter } from "../src/client.ts";

const run = promisify(execFile);
const packageDir = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const port = 8800 + Math.floor(Math.random() * 1000);
const url = `http://127.0.0.1:${port}/sync`;
let wrangler: ChildProcess;
let example: string;

/** A test token: `<uid>:<expiresAt>`, as `tests-e2e/worker.ts` verifies it. */
const token = (user: string) => `${user}:${Date.now() + 10 * 60_000}`;

beforeAll(async () => {
  const build = run("cargo", ["build", "-q", "-p", "ezsync", "--example", "durable_object"], {
    cwd: repo,
  });
  wrangler = spawn(
    "node_modules/.bin/wrangler",
    ["dev", "--config", "tests-e2e/wrangler.jsonc", "--port", String(port), "--ip", "127.0.0.1"],
    { cwd: packageDir, env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
  );
  let output = "";
  wrangler.stdout!.on("data", (chunk) => (output += chunk));
  wrangler.stderr!.on("data", (chunk) => (output += chunk));
  await vi.waitFor(() => expect(output).toContain("Ready on"), { timeout: 60_000, interval: 100 });
  await build;
  example = `${repo}target/debug/examples/durable_object`;
});

afterAll(() => {
  wrangler?.kill();
});

/** The TypeScript client: rows in memory, its outbox and sync state in sql.js. */
function browserClient(user: string) {
  const rows = new Map<string, Record<string, unknown>>();
  const operations = {
    insert: async (_: string, row: any) => void rows.set(String(row.id), row),
    update: async (_: string, row: any) =>
      void rows.set(String(row.id), { ...rows.get(String(row.id)), ...row }),
    delete: async (_: string, id: unknown) => void rows.delete(String(id)),
    get: async (_: string, id: unknown) => rows.get(String(id)),
    getMany: async () => [...rows.values()],
  };
  const dbStorage = createLocalDBStorage({ dialect: "sqlite", open: () => openSqlJsEngine() });
  const transaction = (fn: (tx: any, context: any) => Promise<unknown>) =>
    dbStorage.transaction((sql) => fn(operations, { operations, native: sql, sql }));
  const collections = [{ name: "todos", adapterConfig: {}, primaryField: "id" }] as const;
  const client = createSyncClient({
    collections,
    dbAdapter: {
      ...operations,
      dbStorage,
      queryBuilder: {},
      querySchema: { todos: {} },
      transaction,
      commitLocalMutation: ({ mutate, persistOutboxEvent }: any) =>
        transaction(async (_, context) => {
          await mutate(context);
          await persistOutboxEvent(context);
        }),
    },
    syncAdapter: createDurableObjectSyncAdapter({
      url,
      collections,
      getToken: () => token(user),
    }),
  } as never) as any;
  return { client, rows };
}

/** Runs the native device: it writes one todo and waits for `expected`, then prints its rows. */
async function nativeDevice(user: string, id: string, title: string, expected: string[]) {
  const { stdout } = await run(example, [
    url.replace("http", "ws"),
    token(user),
    id,
    title,
    ...expected,
  ]);
  return JSON.parse(stdout) as Record<string, unknown>[];
}

test("a browser and a native client sync through a real Durable Object", async () => {
  const user = `interop-${crypto.randomUUID()}`;
  const browser = browserClient(user);
  browser.client.startSync();
  await browser.client.collections.todos.insert({ id: "b1", title: "from the browser", done: 0 });
  await vi.waitFor(async () => expect((await browser.client.getPendingWrites()).total).toBe(0), {
    timeout: 30_000,
    interval: 50,
  });

  // The native device pulls the browser's todo and pushes its own.
  const rows = await nativeDevice(user, "n1", "from native", ["b1"]);
  expect(rows).toEqual([
    { id: "b1", title: "from the browser", done: 0 },
    { id: "n1", title: "from native", done: 0 },
  ]);

  // The browser pulls the native todo live.
  await vi.waitFor(() => expect(browser.rows.get("n1")).toEqual(rows[1]), {
    timeout: 30_000,
    interval: 50,
  });

  // A second native device, offline meanwhile, catches up from its first pull.
  const later = await nativeDevice(user, "n2", "later", ["b1", "n1"]);
  expect(later.map((row) => row.id)).toEqual(["b1", "n1", "n2"]);
  await vi.waitFor(() => expect(browser.rows.has("n2")).toBe(true), { timeout: 30_000 });
  await browser.client.dispose();
});
