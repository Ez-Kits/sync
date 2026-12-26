# Example: wa-sqlite storage

wa-sqlite with a persistent VFS: OPFS by default, or IndexedDB with `?vfs=indexeddb`.

Package: [`@ez-kits/sync-client-storage-wa-sqlite`](../../packages/client-storage-wa-sqlite)

## What it shows

- Pick the VFS for your browsers: OPFS is faster, IndexedDB works everywhere.
- `vite.config.ts` excludes `@journeyapps/wa-sqlite` from dependency optimizing, so it finds its `.wasm` files.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp dev
```

Try `?vfs=indexeddb`: it is a separate database.

## Files

- `src/db/worker.ts`: the engine and the VFS switch
- `src/db/storage.ts`: the storage
