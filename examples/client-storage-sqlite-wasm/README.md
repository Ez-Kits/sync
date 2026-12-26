# Example: SQLite WASM storage

The official SQLite WASM build, saved in the Origin Private File System (OPFS) through its SAH pool VFS.

Package: [`@ez-kits/sync-client-storage-sqlite-wasm`](../../packages/client-storage-sqlite-wasm)

## What it shows

- Writes go straight to OPFS: no full-database saves, so it suits large databases.
- `vite.config.ts` excludes `@sqlite.org/sqlite-wasm` from dependency optimizing, so it finds its `.wasm` file.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp dev
```

Open a second tab and close the leader: another tab takes over.

## Files

- `src/db/worker.ts`: the engine and its OPFS options
- `src/db/storage.ts`: the storage
