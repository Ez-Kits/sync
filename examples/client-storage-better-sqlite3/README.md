# Example: better-sqlite3 storage

A todo list in the terminal, saved to a native SQLite file.

Package: [`@ez-kits/sync-client-storage-better-sqlite3`](../../packages/client-storage-better-sqlite3)

## What it shows

- `createBetterSqlite3DBStorage` opens `todos.db` in the Node.js process, with no worker.
- The collections and the Drizzle adapter are the same as in a browser app.
- `reset` deletes the database file.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
node src/main.ts add Buy milk
node src/main.ts done Buy milk
node src/main.ts list
node src/main.ts reset
```

## Files

- `src/main.ts`: the storage, the client and the commands
- `src/db/schema.ts`, `src/db/migrations.ts`: the app's table
