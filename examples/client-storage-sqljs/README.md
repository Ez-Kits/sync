# Example: sql.js storage

The sql.js storage engine: SQLite in memory in a worker, saved to IndexedDB after every commit.

Package: [`@ez-kits/sync-client-storage-sqljs`](../../packages/client-storage-sqljs)

## What it shows

- `src/db/worker.ts` starts the engine in a worker; `src/db/storage.ts` connects the page to it.
- Tabs with the same `key` share one database: one tab leads and the others forward to it. The page shows this tab's role.
- "Delete the local database" calls `client.destroy()`, which clears it in every tab.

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

- `src/db/worker.ts`: the engine
- `src/db/storage.ts`: the storage
- `src/main.ts`: the page, with the role and the delete button
