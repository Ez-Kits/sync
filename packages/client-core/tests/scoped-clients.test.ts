import { expect, test, vi } from "vite-plus/test";
import { createScopedClients } from "../src/bindings";
import { clientConfig, fakeDBStorage, makeDb, tick } from "./helpers/storage";

const createDB = () => makeDb(undefined, undefined, fakeDBStorage());

const scopedConfig = (db = createDB()) => ({
  config: clientConfig(db),
  db,
});

test("releasing a lease twice releases it once", async () => {
  const { config, db } = scopedConfig();
  const clients = createScopedClients({ createConfig: () => config });
  const first = clients.acquire("alice");
  const second = clients.acquire("alice");
  await first.client;
  const close = vi.spyOn(db.dbStorage, "close");
  first.release();
  first.release();
  await tick();
  expect(close).not.toHaveBeenCalled();
  second.release();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
});

test("a scope reopens after its client failed to open or to close", async () => {
  const failing = createDB();
  Object.defineProperty(failing.dbStorage, "ready", { value: Promise.reject(new Error("no")) });
  failing.dbStorage.ready.catch(() => undefined);
  // Its cleanup fails too; the open error is the one reported.
  vi.spyOn(failing.dbStorage, "close").mockRejectedValue(new Error("cleanup failed"));
  const closingFails = createDB();
  vi.spyOn(closingFails.dbStorage, "close").mockRejectedValue(new Error("close failed"));
  const queue = [failing, closingFails, createDB()];
  const createConfig = vi.fn(() => scopedConfig(queue.shift()).config);
  const clients = createScopedClients({ createConfig });

  const notOpened = clients.acquire("alice");
  await expect(notOpened.client).rejects.toThrow("no");
  notOpened.release();
  await tick();

  const notClosed = clients.acquire("alice");
  await notClosed.client;
  notClosed.release();
  await tick();

  const reopened = clients.acquire("alice");
  await expect(reopened.client).resolves.toBeDefined();
  expect(createConfig).toHaveBeenCalledTimes(3);
});

test("a scope closed twice in a row is reopened only after both closes", async () => {
  const closes: Array<() => void> = [];
  const createConfig = vi.fn(() => {
    const db = createDB();
    vi.spyOn(db.dbStorage, "close").mockImplementation(
      () => new Promise<void>((resolve) => closes.push(resolve)),
    );
    return scopedConfig(db).config;
  });
  const clients = createScopedClients({ createConfig });

  const first = clients.acquire("alice");
  await first.client;
  first.release();
  await vi.waitFor(() => expect(closes).toHaveLength(1));

  // Leased and released while the first close runs: its own close waits for its open.
  const second = clients.acquire("alice");
  second.release();
  await tick();
  closes[0]!();
  await vi.waitFor(() => expect(closes).toHaveLength(2));

  // The first close ended; the second one has not: a new lease must still wait.
  const third = clients.acquire("alice");
  await tick();
  expect(createConfig).toHaveBeenCalledTimes(2);
  closes[1]!();
  await third.client;
  expect(createConfig).toHaveBeenCalledTimes(3);
});
