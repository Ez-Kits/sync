---
title: Create your tables
description: Create the tables of your app, and change them later.
buildsOn: [getting-started/quick-start]
---

There are two kinds of tables in the local database:

| Tables                    | Who creates and upgrades them |
| ------------------------- | ----------------------------- |
| `ez_sync_*` (outbox, ...) | **Ez Sync**, automatically     |
| Your collection tables    | **You**                       |

The ORM definitions (a Drizzle table, a TypeORM entity) tell the ORM what the table looks like. They do **not** create it. You create it with SQL.

## Where to run migrations

Run your migrations in the **storage worker**, inside the function you pass to `startDBStorageWorker`. That function runs only in the leader's worker, right after the engine opens and before any query from any tab.

```ts file=src/db/worker.ts
import { startDBStorageWorker } from "@ez-kits/sync-client-core";
import {
  openSqlJsEngine,
  type SqlJsEngineOptions,
} from "@ez-kits/sync-client-storage-sqljs/worker";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { migrate } from "./migrations";

startDBStorageWorker<SqlJsEngineOptions>(async (options) => {
  const engine = await openSqlJsEngine({ ...options, wasmUrl });
  try {
    await migrate(engine);
  } catch (error) {
    await engine.close(); // release the database so the next attempt can open it
    throw error;
  }
  return engine;
});
```

`engine` is a `DBExecutor`: it has one method, `exec({ sql, params, method })`.

- `method: "run"` runs a statement and returns no rows.
- `method: "all"` returns all rows (as arrays by default; add `rowMode: "object"` for objects).
- `method: "get"` returns only the first row.

## Write migrations that can run many times

The worker runs `open` again every time a tab becomes leader: on each visit, and when the leader tab closes and another takes over. Make every migration **safe to run twice**:

- `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`.
- Before `ALTER TABLE ... ADD COLUMN`, check that the column is missing.

For SQLite, number your steps and let the database remember the last one that ran. Each step runs once. If the tab closes in the middle of a step, nothing of it is saved, and it runs again on the next visit:

```ts file=src/db/migrations.ts
import type { DBExecutor } from "@ez-kits/sync-client-core";

const run = (sql: string) => ({ sql, params: [], method: "run" as const });

const steps: string[] = [
  // version 1
  `CREATE TABLE IF NOT EXISTS todos (
     id TEXT PRIMARY KEY NOT NULL,
     title TEXT NOT NULL,
     completed INTEGER NOT NULL DEFAULT 0,
     updatedAt INTEGER NOT NULL
   )`,
  // version 2
  `ALTER TABLE todos ADD COLUMN projectId TEXT`,
];

export async function migrate(db: DBExecutor): Promise<void> {
  const { rows } = await db.exec({ sql: "PRAGMA user_version", params: [], method: "all" });
  const current = Number((rows[0] as unknown[] | undefined)?.[0] ?? 0);
  for (let version = current; version < steps.length; version += 1) {
    try {
      // The step and its version number are saved together, or neither is.
      await db.exec(
        run(`BEGIN; ${steps[version]}; PRAGMA user_version = ${version + 1}; COMMIT`),
      );
    } catch (error) {
      await db.exec(run("ROLLBACK")).catch(() => {});
      throw error;
    }
  }
}
```

Add a new step at the end for every change, and never edit a step that users already have.

The worker is the only place where you write `BEGIN` and `COMMIT` yourself. On the page, use `dbAdapter.transaction()`.

On Postgres (PGlite) keep the version in a small table of your own instead of `PRAGMA user_version`, or use `ADD COLUMN IF NOT EXISTS`.

> [!WARNING]
> **Do not name your tables `ez_sync_*`.** That prefix belongs to Ez Sync.

## No foreign keys between synced tables

Leave `REFERENCES` and `FOREIGN KEY` out of the `CREATE TABLE` statements of synced tables. Changes do not always arrive in the order in which they were made, so a todo can arrive before the list that it belongs to. With a foreign key, the database rejects that todo and the pull cannot finish.

Keep the id in a normal column, such as `listId`, and join on it when you read. An index on that column keeps the join fast. Your server can still have the foreign key: see [Delete rows together](../backends/durable-objects.md#delete-rows-together).

## Write the SQL with an ORM

### With drizzle-kit

You can generate the SQL from your Drizzle schema with [drizzle-kit](https://orm.drizzle.team/docs/kit-overview) (`drizzle-kit generate`) and paste or import the generated statements into your migration steps. Take out the foreign keys. Ez Sync does not run drizzle-kit for you.

### With TypeORM

Write the `CREATE TABLE` statements the same way. Do not rely on TypeORM's `synchronize: true`; it is not designed to run from several tabs and workers.

## Columns and types to keep in mind

- **Booleans** in SQLite are `INTEGER` (0 or 1). Drizzle's `integer({ mode: "boolean" })` and TypeORM's `boolean` columns convert for you.
- **Timestamps**: store numbers (`Date.now()`), as `INTEGER` in SQLite or `BIGINT` in Postgres. They are easy to compare and to sync.
- **JSON**: SQLite stores it as `TEXT` (Drizzle `text({ mode: "json" })`), Postgres as `JSONB`.
- The data you sync is exactly the row. Columns that are local only (for example a UI flag) are pushed too. Leave them out in the sync adapter's `serializeCreate` / `serializeUpdate` if the backend should not see them.

## Starting over

To wipe the local database (for example on sign-out), call `await client.destroy()`. It deletes the database in every tab, with the engine's own method. See [Deleting the local database](syncing.md#deleting-the-local-database).

Checkpoints live in the database too, so a fresh database starts a full pull.

## Next

- [Choose a storage engine](storage-engines.md)
