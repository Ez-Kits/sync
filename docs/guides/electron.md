---
title: Electron
description: Share one native database between the windows of a desktop app.
demo: false
---

In an Electron app, Ez Sync runs in your windows as it does in browser tabs. The database is a native SQLite file that the main process opens and every window shares.

You need Electron 40 or newer.

```bash
npm install @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5 \
  @ez-kits/sync-client-storage-electron \
  @ez-kits/sync-client-storage-better-sqlite3 better-sqlite3
npm install -D @types/better-sqlite3
```

better-sqlite3 does not need a rebuild for Electron.

## Open the database in the main process

Call `serveElectronDBStorage` once, before you open a window:

```ts file=main.ts
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  destroyBetterSqlite3Database,
  openBetterSqlite3Engine,
} from "@ez-kits/sync-client-storage-better-sqlite3";
import { serveElectronDBStorage } from "@ez-kits/sync-client-storage-electron/main";
import { app, BrowserWindow } from "electron";
import { migrate } from "./migrations.ts";

// A second instance would open the same file without knowing about this one.
if (!app.requestSingleInstanceLock()) app.exit();

const filename = join(app.getPath("userData"), "my-app.db");

serveElectronDBStorage({
  open: async () => {
    const engine = await openBetterSqlite3Engine({ filename });
    await migrate(engine);
    return engine;
  },
  destroy: () => destroyBetterSqlite3Database({ filename }),
});

void app.whenReady().then(() => {
  const window = new BrowserWindow({
    webPreferences: {
      preload: createRequire(import.meta.url).resolve(
        "@ez-kits/sync-client-storage-electron/preload",
      ),
    },
  });
  void window.loadURL("app://my-app/index.html"); // see "Load your page over a custom protocol"
});
```

## Load the preload script

The preload script passes each window's connection to the main process. It works with `sandbox` and `contextIsolation` on, which are Electron's defaults.

- **No preload script yet?** Point `preload` at the package's file, as above.
- **Have one?** Import the entry in it, and let your bundler include it, because a sandboxed preload script cannot load packages:

  ```ts file=preload.ts
  import "@ez-kits/sync-client-storage-electron/preload";
  ```

## Create the storage in the window

```ts file=renderer/client.ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createElectronDBStorage } from "@ez-kits/sync-client-storage-electron";
import { todosCollection } from "./collections";

const dbStorage = createElectronDBStorage({ key: "my-app" });
const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

export const client = createSyncClient({ collections: [todosCollection], dbAdapter });
```

From here on nothing is specific to Electron: collections, live queries, sync adapters and the [functions for your components](components.md) are the same as in a browser app. To use those, call the function of your framework's package here in place of `createSyncClient`. It takes the same options.

## Load your page over a custom protocol

The sync engine is a `.wasm` file, and a page loaded from `file://` cannot fetch it. Serve your built page from a protocol of your own, which Electron recommends for security too:

```ts
import { join } from "node:path";
import { net, protocol } from "electron";
import { pathToFileURL } from "node:url";

// Before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Once it is ready, before opening a window. `rendererDir` is the folder of the built page.
protocol.handle("app", ({ url }) =>
  net.fetch(pathToFileURL(join(rendererDir, new URL(url).pathname)).href),
);
```

With a Content Security Policy, allow `'wasm-unsafe-eval'` in `script-src`.

## Which pages may connect

Only the main frame of a window can connect, never an iframe. By default its page must also come with the app: from a file, a custom protocol, or a development server on this machine. Pass `isTrusted` to decide yourself:

```ts
serveElectronDBStorage(engine, {
  isTrusted: (frame) => new URL(frame.url).protocol === "app:",
});
```

A page chooses only its `key`. If your app uses more than one, `open` receives it as `open({ key })`. Look it up in a list of your own rather than using it as a file name.

## Good to know

- **One window syncs.** It is the leader, like the leading tab in a browser. When it closes or reloads, another window takes over.
- **No window, no sync.** To keep syncing in the background, keep a hidden window open (`new BrowserWindow({ show: false })`).
- **Queries run in the main process.** better-sqlite3 is synchronous, so a very slow query also blocks menus and window handling.
- **To sync without any window**, for example in a tray app, run the client in the main process with [`createBetterSqlite3DBStorage`](node-and-tests.md#keep-the-data-in-a-file). Do not open the same file from windows then.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/client-storage-electron) and the [API reference](../api/storage-electron.md).
