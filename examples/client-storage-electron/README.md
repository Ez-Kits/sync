# Example: Electron storage

A desktop todo list whose windows share one native SQLite file.

Package: [`@ez-kits/sync-client-storage-electron`](../../packages/client-storage-electron)

## What it shows

- The main process opens the database with better-sqlite3; the windows never touch the file.
- The page is the same code as in the browser examples. Only `db/storage.ts` differs.
- Close the window that leads, and another one takes over.
- A custom `app://` protocol, so the page can load the sync engine's `.wasm` file.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp run start
```

The first start downloads Electron.

## Files

- `src/main/main.ts`: the database, the protocol and the windows
- `src/renderer/db/storage.ts`: the storage
- `src/renderer/sync.ts`: the collections and the client
