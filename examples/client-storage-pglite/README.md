# Example: PGlite storage

Postgres in the browser with PGlite, saved to IndexedDB, and Drizzle's Postgres dialect.

Package: [`@ez-kits/sync-client-storage-pglite`](../../packages/client-storage-pglite)

## What it shows

- The table is a `pgTable`, so `defineDrizzleCollection` needs `primaryField`, and the client uses `createDrizzlePgDBAdapter`.
- The migration is Postgres SQL (note the quoted `"updatedAt"`).

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp dev
```

Reload: the todos are still there.

## Files

- `src/db/schema.ts`: the Postgres table
- `src/db/migrations.ts`: the Postgres migration
- `src/db/worker.ts`: the engine
- `src/sync.ts`: the Postgres adapter
