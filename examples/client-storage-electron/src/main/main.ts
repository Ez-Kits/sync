import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  destroyBetterSqlite3Database,
  openBetterSqlite3Engine,
} from "@ez-kits/sync-client-storage-better-sqlite3";
import { serveElectronDBStorage } from "@ez-kits/sync-client-storage-electron/main";
import { app, BrowserWindow, net, protocol } from "electron";
import { migrate } from "./migrations.ts";

const rendererDir = join(import.meta.dirname, "../../dist");
const pageUrl = "app://todos/index.html";

// A second instance would open the same file without knowing about this one.
if (!app.requestSingleInstanceLock()) app.exit();

// The page needs a protocol other than file: to load the sync engine.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const filename = join(app.getPath("userData"), "todos.db");

// Opens the file for the leading window; the other windows share it.
serveElectronDBStorage({
  open: async () => {
    const engine = await openBetterSqlite3Engine({ filename });
    await migrate(engine);
    return engine;
  },
  // Lets `client.destroy()` delete the database.
  destroy: () => destroyBetterSqlite3Database({ filename }),
});

function openWindow() {
  const window = new BrowserWindow({
    width: 560,
    height: 640,
    webPreferences: {
      // The app has no preload script of its own, so it uses the package's.
      preload: createRequire(import.meta.url).resolve(
        "@ez-kits/sync-client-storage-electron/preload",
      ),
    },
  });
  // The page asks for another window with `window.open`; open it like this one.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === pageUrl) openWindow();
    return { action: "deny" };
  });
  void window.loadURL(pageUrl);
}

// Not `await app.whenReady()`: Electron gets ready only once this module has run.
void app.whenReady().then(() => {
  protocol.handle("app", ({ url }) =>
    net.fetch(pathToFileURL(join(rendererDir, new URL(url).pathname)).href),
  );
  openWindow();
});

app.on("second-instance", openWindow);
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) openWindow();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
