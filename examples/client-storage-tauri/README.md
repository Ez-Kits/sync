# Example: Tauri storage

A desktop todo list whose windows share one native SQLite file.

Package: [`@ez-kits/sync-client-storage-tauri`](../../packages/client-storage-tauri), with the Rust plugin [`tauri-plugin-ezsync`](../../crates/tauri-plugin-ezsync)

## What it shows

- The plugin opens the database in the app's data folder; the page never touches the file.
- The page is the same code as in the browser examples. Only `db/storage.ts` differs.
- Close the window that leads, and another one takes over.

## Run it

You need Rust and [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/) for your system. From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp run start
```

The first start compiles the app, which takes a few minutes.

## Files

- `src-tauri/src/main.rs`: registers the plugin
- `src-tauri/capabilities/default.json`: lets the windows use it
- `src-tauri/tauri.conf.json`: the Content Security Policy that the sync engine needs
- `src/db/storage.ts`: the storage
