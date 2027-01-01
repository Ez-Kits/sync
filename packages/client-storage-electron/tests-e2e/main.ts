import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  destroyBetterSqlite3Database,
  openBetterSqlite3Engine,
} from "@ez-kits/sync-client-storage-better-sqlite3";
import { isLocalPage, serveElectronDBStorage } from "@ez-kits/sync-client-storage-electron/main";
import { app, BrowserWindow, net, protocol } from "electron";
import type { PageState } from "./types.ts";

// Runs inside Electron's main process; see run.ts.

const pageDir = join(import.meta.dirname, "dist");
const dataDir = mkdtempSync(join(tmpdir(), "ez-sync-electron-"));
const filename = join(dataDir, "todos.db");

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
app.setPath("userData", join(dataDir, "profile"));
// The test closes windows and opens new ones.
app.on("window-all-closed", () => {});

let opened = 0;
serveElectronDBStorage(
  {
    open: async ({ key }) => {
      assert.equal(key, "todos");
      opened += 1;
      const engine = await openBetterSqlite3Engine({ filename });
      engine.database.exec(
        "CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, title TEXT NOT NULL)",
      );
      return engine;
    },
    destroy: () => destroyBetterSqlite3Database({ filename }),
  },
  { isTrusted: (frame) => isLocalPage(frame) && !frame.url.includes("untrusted") },
);

async function openWindow(query = ""): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      // Sandboxed and isolated, Electron's defaults.
      preload: createRequire(import.meta.url).resolve(
        "@ez-kits/sync-client-storage-electron/preload",
      ),
    },
  });
  window.webContents.on("console-message", ({ message }) => console.log("  [page]", message));
  await window.loadURL(`app://test/index.html${query}`);
  return window;
}

const run = (window: BrowserWindow, call: string): Promise<unknown> =>
  window.webContents.executeJavaScript(`page.${call}`);

/** Wait until the page's state matches. */
async function expectState(window: BrowserWindow, expected: Partial<PageState>): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const state = (await run(window, "state()")) as PageState;
    try {
      assert.deepEqual({ ...state, ...expected }, state);
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function test(name: string, body: () => Promise<void>): Promise<void> {
  await body();
  console.log(`✓ ${name}`);
}

async function main(): Promise<void> {
  await app.whenReady();
  protocol.handle("app", ({ url }) =>
    net.fetch(pathToFileURL(join(pageDir, new URL(url).pathname)).href),
  );

  const first = await openWindow();
  await expectState(first, { role: "leader" });
  const second = await openWindow();
  await expectState(second, { role: "follower" });

  await test("windows share the database and the leading one pushes", async () => {
    await run(second, `add("a")`);
    await expectState(first, { titles: ["a"], pushed: ["a"], pending: 0 });
    await expectState(second, { titles: ["a"], pushed: [], pending: 0 });
    assert.equal(opened, 1);
  });

  await test("reloading the leading window hands the lead over", async () => {
    first.webContents.reload();
    await expectState(second, { role: "leader" });
    await run(second, `add("b")`);
    await expectState(first, { role: "follower", titles: ["a", "b"] });
    await expectState(second, { pushed: ["b"], pending: 0 });
  });

  await test("a transaction is rolled back when its window goes away", async () => {
    await run(first, "leaveTransactionOpen()");
    first.destroy();
    await run(second, `add("c")`);
    await expectState(second, { titles: ["a", "b", "c"], pending: 0 });
  });

  await test("closing the leading window hands the lead over", async () => {
    const third = await openWindow();
    await expectState(third, { role: "follower", titles: ["a", "b", "c"] });
    second.destroy();
    await expectState(third, { role: "leader" });
    await run(third, `add("d")`);
    await expectState(third, { titles: ["a", "b", "c", "d"], pushed: ["d"], pending: 0 });
    third.destroy();
  });

  const titles = ["a", "b", "c", "d"];
  for (const framework of ["solid", "svelte", "vue"]) {
    await test(`a live query of ${framework} follows the writes of every window`, async () => {
      const window = await openWindow(`?framework=${framework}`);
      await expectState(window, { role: "leader", titles });
      const other = await openWindow();
      titles.push(framework);
      await run(other, `add("${framework}")`);
      await expectState(window, { titles, pushed: [framework], pending: 0 });
      window.destroy();
      other.destroy();
    });
  }

  await test("a window can delete the database", async () => {
    const window = await openWindow();
    await expectState(window, { role: "leader", titles });
    await run(window, "destroy()");
    assert.equal(existsSync(filename), false);
    window.destroy();
  });

  await test("a page that is not trusted gets an error", async () => {
    const untrusted = await openWindow("?untrusted");
    await expectState(untrusted, {
      titles: [],
      error: "Error: This page may not use the database: app://test/index.html?untrusted",
    });
  });
}

main().then(
  () => finish(0),
  (error: unknown) => {
    console.error(error);
    finish(1);
  },
);

function finish(code: number): void {
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows keeps the files locked until the process ends.
  }
  app.exit(code);
}
