---
title: Tauri
description: Keep the data of a Tauri app in a native SQLite file.
demo: false
---

In a [Tauri](https://tauri.app) 2 app, Ez Sync runs in your windows as it does in browser tabs. The database is a native SQLite file that a [Tauri plugin](https://v2.tauri.app/develop/plugins/) opens and every window shares.

This is for desktop apps on Windows, macOS and Linux. Tauri's mobile targets are not tested yet.

## Install the plugin

With the Tauri CLI 2.12 or newer, run this in your app's folder:

```bash
npm run tauri add ezsync
npm install @ez-kits/sync-client-storage-tauri @ez-kits/sync-client-core \
  @ez-kits/sync-client-drizzle-adapter drizzle-orm@1.0.0-rc.5
```

`tauri add` installs the Rust crate, registers the plugin and adds its permission to your capability. It installs JavaScript packages only for Tauri's official plugins, so you install `@ez-kits/sync-client-storage-tauri` yourself.

## Check the setup

These are the two changes that `tauri add` makes. Make them yourself if you use an older CLI, after `cargo add tauri-plugin-ezsync --manifest-path src-tauri/Cargo.toml`.

The plugin is registered in `src-tauri/src/lib.rs` or `main.rs`:

```rust
tauri::Builder::default()
    .plugin(tauri_plugin_ezsync::init())
    .run(tauri::generate_context!())
    .expect("error while running the app");
```

Your windows are allowed to use it:

```json file=src-tauri/capabilities/default.json
{
  "identifier": "default",
  "windows": ["main"],
  "permissions": ["core:default", "ezsync:default"]
}
```

A window without this permission cannot reach the database. If your app has more than one window, list them all under `windows`, or use `["*"]`.

## Create the storage in the window

```ts file=db/client.ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { createTauriDBStorage } from "@ez-kits/sync-client-storage-tauri";
import { todosCollection } from "./collections";
import { migrate } from "./migrations";

const dbStorage = createTauriDBStorage({
  filename: "my-app.db", // in the app's data folder
  migrate,
});
const dbAdapter = createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

export const client = createSyncClient({ collections: [todosCollection], dbAdapter });
```

There is no worker file. `migrate` receives the engine and creates your tables, as in [Create your tables](database-schema.md).

From here on nothing is specific to Tauri: collections, live queries, sync adapters and the [functions for your components](components.md) are the same as in a browser app. To use those, call the function of your framework's package here in place of `createSyncClient`. It takes the same options.

## Allow the sync engine in your Content Security Policy

The sync engine is WebAssembly. If `src-tauri/tauri.conf.json` sets a `csp`, add `'wasm-unsafe-eval'` to `script-src`, and your backend to `connect-src`:

```json
"security": {
  "csp": "default-src 'self' ipc: http://ipc.localhost; script-src 'self' 'wasm-unsafe-eval'"
}
```

## Choose where the files are

Databases are in the app's data folder. Pick another one when you register the plugin:

```rust
.plugin(tauri_plugin_ezsync::Builder::new().directory(path).build())
```

A page passes only a file name. The plugin rejects anything that points outside this folder.

## Good to know

- **One window syncs.** It is the leader, like the leading tab in a browser. When it closes or reloads, another window takes over.
- **No window, no sync.** To keep syncing in the background, keep a hidden window. macOS can pause pages that are not visible; set [`backgroundThrottling`](https://v2.tauri.app/reference/config/) to `"disabled"` for that window.
- **One instance of the app.** A second instance would open the same file without knowing about the first, so add the [single instance plugin](https://v2.tauri.app/plugin/single-instance/).
- **Large blobs are slow**, because every value travels between the page and Rust as JSON. Keep big files outside the database.
- **The official SQL plugin** can be used in the same app for other databases. Do not open Ez Sync's file with it.

See the [example app](https://github.com/Ez-Kits/sync/tree/main/examples/client-storage-tauri) and the [API reference](../api/storage-tauri.md).
