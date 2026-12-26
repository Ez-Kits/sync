# Example: Drizzle

A todo list on a local SQLite database (sql.js), read and written with Drizzle. No backend: it shows the smallest complete setup.

Package: [`@ez-kits/sync-client-drizzle-adapter`](../../packages/client-drizzle)

## What it shows

- Tables are plain Drizzle `sqliteTable`s; `defineDrizzleCollection` turns one into a synced collection.
- Reads are ordinary Drizzle queries in `client.liveQuery`, re-run whenever the table changes, in any tab.
- Writes go through `client.collections.todos`, so EzSync records them for sync.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp dev
```

Open a second tab: both stay current. Reload: the todos are still there.

## Files

- `src/db/schema.ts`: the table
- `src/db/migrations.ts`: creates the table
- `src/db/worker.ts and src/db/storage.ts`: the storage engine
- `src/sync.ts`: the collection and the client
- `src/main.ts`: the page
