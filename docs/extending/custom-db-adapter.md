---
title: Another ORM
description: Write a DB adapter for another ORM, or for plain SQL.
buildsOn: [getting-started/quick-start]
---

A **DB adapter** connects a DB storage to a way of querying it: an ORM (Drizzle, TypeORM) or plain SQL. Write one to use another ORM (Kysely, MikroORM, ...) or none at all.

An adapter has three jobs:

| Job              | What it means                                                                        |
| ---------------- | ------------------------------------------------------------------------------------ |
| **Collections**  | A `define...Collection` helper that describes a collection's table for your adapter. |
| **CRUD**         | `insert`, `update`, `delete`, `get`, `getOptional`, `getMany` by collection name.    |
| **Transactions** | `transaction(fn)` and `commitLocalMutation(...)`, on `dbStorage.transaction`.        |

Plus `queryBuilder` and `querySchema`, which live queries receive, and two optional hooks:

- `initialize()`: the client calls it once the storage is ready and its own tables exist, so an adapter that opens something of its own (an ORM data source) can open it there.
- `close()`: the client's `dispose()` calls it after sync stops and before it closes `dbStorage`, so the adapter can release what it opened. Leave `dbStorage` to the client.

The outbox and the sync state are not the adapter's job. The sync client keeps them itself, in `ez_sync_*` tables of the same database, and writes them through the `sql` executor of each transaction context, so a local write and its outbox event commit together.

This page builds a complete, working adapter for **plain SQL on SQLite**, about 200 lines. It is a good template for any ORM: replace the SQL strings with your ORM's calls.

## The rules

Read these first; each one protects a guarantee.

1. **One storage, one dialect.** Every statement runs on `config.dbStorage`. Throw if `dbStorage.dialect` is not the dialect you generate SQL for.
2. **Never send `BEGIN` / `COMMIT`.** Open transactions with `dbStorage.transaction((tx) => ...)`. If your ORM manages transactions itself, map them onto `dbStorage.transaction` (the TypeORM adapter does this) or do not use that feature.
3. **Inside a transaction, use only its executor `tx`.** A statement sent on `dbStorage` while a transaction is open waits for that transaction to end: awaiting it inside the transaction deadlocks until the timeout.
4. **`commitLocalMutation` is atomic.** Run `mutate` and `persistOutboxEvent` in **one** transaction, in that order, and pass both the same context.
5. **The context's `sql` is the transaction's executor.** The client writes its outbox through it, so it must run on the same transaction as `operations`. For plain SQL it is `tx` itself. `native` is your own handle for app code (a Drizzle database bound to `tx`, a TypeORM `EntityManager`); for plain SQL it is `tx` too.
6. **`getOptional` returns `undefined` only when the row is missing.** A failed query must reject, never look like "missing". `get` rejects when the row is missing. Sync decisions depend on this.
7. **`update` is partial.** It receives the primary key plus only the changed fields. Leave other columns untouched.
8. **Leave the `ez_sync_*` tables alone.** The client creates and upgrades them. Do not name your own tables with that prefix.

## Step 1: collections

A collection config is a plain object: `{ name, adapterConfig, primaryField, syncAdapter? }`. `adapterConfig` holds whatever your adapter needs; here, a table name and its columns. The type parameters carry the row types to `client.collections`.

```ts file=src/sql-adapter/collection.ts
import type { CollectionConfig } from "@ez-kits/sync-client-core";

export interface SqlTableConfig {
  table: string;
  columns: readonly string[];
}

export type SqlCollectionConfig<TName extends string, Row, PK extends keyof Row> = CollectionConfig<
  TName,
  SqlTableConfig, // adapterConfig
  Partial<Row>, // what update() accepts
  Row, // what insert() accepts
  Row, // what get() returns
  PK
>;

/**
 * defineSqlCollection<Todo>()({ name: "todos", table: "todos", columns: [...], primaryField: "id" })
 * The first call fixes the row type; the second infers the rest.
 */
export function defineSqlCollection<Row extends Record<string, unknown>>() {
  return <TName extends string, PK extends keyof Row & string>(options: {
    name: TName;
    table: string;
    columns: readonly (keyof Row & string)[];
    primaryField: PK;
  }): SqlCollectionConfig<TName, Row, PK> => ({
    name: options.name,
    adapterConfig: { table: options.table, columns: options.columns },
    primaryField: options.primaryField,
  });
}
```

## Step 2: the query builder

Live queries call `query(adapter.queryBuilder, adapter.querySchema)`. For an ORM, `queryBuilder` is the ORM's database object. For plain SQL, a tiny helper:

```ts file=src/sql-adapter/query-builder.ts
import type { DBExecutor } from "@ez-kits/sync-client-core";

export interface SqlQueryBuilder {
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export function queryBuilderFor(executor: DBExecutor): SqlQueryBuilder {
  return {
    async all<T>(sql: string, params: unknown[] = []) {
      const { rows } = await executor.exec({ sql, params, method: "all", rowMode: "object" });
      return rows as T[];
    },
  };
}
```

## Step 3: CRUD

CRUD runs on an **executor**: the storage itself, or a transaction's `tx`. Building the operations from an executor lets you reuse them inside transactions.

```ts file=src/sql-adapter/operations.ts
import type {
  CollectionConfigMap,
  DBAdapterOperations,
  DBExecutor,
} from "@ez-kits/sync-client-core";
import type { SqlTableConfig } from "./collection";

const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;

export function createOperations<C extends CollectionConfigMap>(
  executor: DBExecutor,
  collections: C,
): DBAdapterOperations<C> {
  const configOf = (name: string) => {
    const config = collections.find((collection) => collection.name === name);
    if (!config) throw new Error(`Unknown collection: ${name}`);
    const { table, columns } = config.adapterConfig as SqlTableConfig;
    return { table: quote(table), columns, primaryField: String(config.primaryField) };
  };
  /** The fields of `data` that are columns, in a stable order. */
  const fieldsOf = (columns: readonly string[], data: unknown) =>
    columns.filter((column) => (data as Record<string, unknown>)[column] !== undefined);

  const getOptional = async (collection: string, id: unknown) => {
    const { table, primaryField } = configOf(collection);
    const { rows } = await executor.exec({
      sql: `SELECT * FROM ${table} WHERE ${quote(primaryField)} = ?`,
      params: [id],
      method: "get",
      rowMode: "object",
    });
    return rows[0]; // undefined only when there is no row; a failed query has rejected already
  };

  const operations = {
    async insert(collection: string, data: unknown) {
      const { table, columns } = configOf(collection);
      const fields = fieldsOf(columns, data);
      await executor.exec({
        sql: `INSERT INTO ${table} (${fields.map(quote).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
        params: fields.map((field) => (data as Record<string, unknown>)[field]),
        method: "run",
      });
    },
    async update(collection: string, data: unknown) {
      const { table, columns, primaryField } = configOf(collection);
      const id = (data as Record<string, unknown>)[primaryField];
      if (id === undefined) throw new Error(`Update requires primary field "${primaryField}"`);
      const fields = fieldsOf(columns, data).filter((field) => field !== primaryField);
      if (fields.length === 0) return;
      await executor.exec({
        sql: `UPDATE ${table} SET ${fields.map((field) => `${quote(field)} = ?`).join(", ")} WHERE ${quote(primaryField)} = ?`,
        params: [...fields.map((field) => (data as Record<string, unknown>)[field]), id],
        method: "run",
      });
    },
    async delete(collection: string, id: unknown) {
      const { table, primaryField } = configOf(collection);
      await executor.exec({
        sql: `DELETE FROM ${table} WHERE ${quote(primaryField)} = ?`,
        params: [id],
        method: "run",
      });
    },
    getOptional,
    async get(collection: string, id: unknown) {
      const row = await getOptional(collection, id);
      if (row === undefined)
        throw new Error(`Row not found in "${collection}" for id ${String(id)}`);
      return row;
    },
    async getMany(collection: string) {
      const { table } = configOf(collection);
      const { rows } = await executor.exec({
        sql: `SELECT * FROM ${table}`,
        params: [],
        method: "all",
        rowMode: "object",
      });
      return rows;
    },
  };
  // The methods are typed by collection name in DBAdapterOperations; the runtime is the same.
  return operations as unknown as DBAdapterOperations<C>;
}
```

Pulled changes are applied through these operations too: Ez Sync calls `getOptional`, then `update` if the row exists or `insert` if not, and `delete` for deletes. A local `upsert` decides the same way, inside its transaction. One `commitLocalMutation` can carry many rows (a `*Many` call or a `client.transaction`): `mutate` writes them all, then `persistOutboxEvent` saves every event.

## Step 4: the adapter

Put it together. `transaction` and `commitLocalMutation` share one helper that opens a storage transaction and builds the context.

```ts file=src/sql-adapter/index.ts
import type {
  BaseDBAdapter,
  CollectionConfigMap,
  CollectionNames,
  DBAdapterOperations,
  DBAdapterTransactionContext,
  DBExecutor,
  DBStorage,
} from "@ez-kits/sync-client-core";
import type { SqlTableConfig } from "./collection";
import { createOperations } from "./operations";
import { queryBuilderFor, type SqlQueryBuilder } from "./query-builder";

export { defineSqlCollection } from "./collection";

/** What live queries receive as `schema`: the table name of each collection. */
export type SqlSchema<C extends CollectionConfigMap> = Record<CollectionNames<C>, string>;

export function createSqlDBAdapter<C extends CollectionConfigMap>(config: {
  dbStorage: DBStorage;
  collections: C;
}): BaseDBAdapter<C, SqlQueryBuilder, SqlSchema<C>> {
  const { dbStorage, collections } = config;
  // Rule 1.
  if (dbStorage.dialect !== "sqlite") {
    throw new Error(`This adapter speaks sqlite, but the storage speaks ${dbStorage.dialect}.`);
  }
  const schema = Object.fromEntries(
    collections.map((collection) => [
      collection.name,
      (collection.adapterConfig as SqlTableConfig).table,
    ]),
  ) as SqlSchema<C>;

  // Rules 2, 3 and 5: one storage transaction; everything inside goes through `tx`.
  const inTransaction = <T>(
    fn: (operations: DBAdapterOperations<C>, context: DBAdapterTransactionContext<C>) => Promise<T>,
  ) =>
    dbStorage.transaction((tx: DBExecutor) => {
      const operations = createOperations(tx, collections);
      return fn(operations, { operations, native: tx, sql: tx });
    });

  return {
    queryBuilder: queryBuilderFor(dbStorage),
    querySchema: schema,
    dbStorage,
    ...createOperations(dbStorage, collections),
    transaction: (fn) => inTransaction(fn),
    // Rule 4: the two steps of a local write, atomically and in order.
    commitLocalMutation: ({ mutate, persistOutboxEvent }) =>
      inTransaction(async (_operations, context) => {
        await mutate(context);
        await persistOutboxEvent(context);
      }),
  };
}
```

## Use it

```ts
import { createSyncClient } from "@ez-kits/sync-client-core";
import { createSqlDBAdapter, defineSqlCollection } from "./sql-adapter";

interface Todo extends Record<string, unknown> {
  id: string;
  title: string;
  completed: number; // SQLite has no booleans
  updatedAt: number;
}

const todosCollection = defineSqlCollection<Todo>()({
  name: "todos",
  table: "todos",
  columns: ["id", "title", "completed", "updatedAt"],
  primaryField: "id",
});

const dbAdapter = createSqlDBAdapter({ dbStorage, collections: [todosCollection] });
const client = createSyncClient({ collections: [todosCollection], dbAdapter, syncAdapter });

await client.collections.todos.insert({
  id: "1",
  title: "Hello",
  completed: 0,
  updatedAt: Date.now(),
});

client.liveQuery({
  collections: ["todos"],
  query: (db) =>
    db.all<Todo>("SELECT * FROM todos WHERE completed = ? ORDER BY updatedAt DESC", [0]),
  onData: render,
});
```

The app still creates the `todos` table itself, in the storage worker (see [Create your tables](../guides/database-schema.md)).

## Making it production-ready

The example is complete but minimal. For a published adapter, also:

- **Convert values.** Decode column types on read (SQLite `0/1` to booleans, JSON text to objects) so `get` returns the same shape the app inserted.
- **Support Postgres** with `$1` placeholders and `ON CONFLICT ... DO UPDATE`. The client's own tables follow `dbStorage.dialect` by themselves.

## Reusing the Drizzle building blocks

If your ORM is Drizzle with another driver, reuse the piece the Drizzle adapter is made of: `createDrizzleProxyDBAdapter(config, driver)` builds the adapter from a `DrizzleProxyDriver`, `{ dialect, createDatabase(executor, relations) }`.

See `packages/client-drizzle/src/sqlite/index.ts` for how the SQLite adapter wires them, and the [Drizzle adapter reference](../api/drizzle-adapter.md#low-level-building-blocks).

## Checklist

- [ ] `createSyncClient` accepts the adapter (it checks `dbStorage` and `commitLocalMutation`).
- [ ] After `insert`, `client.pendingWrites()` lists the record, and `ez_sync_events` holds its event.
- [ ] A throw inside `commitLocalMutation`'s `persistOutboxEvent` leaves **no** row and **no** outbox event.
- [ ] `getOptional` returns `undefined` for a missing row and rejects when the table is missing.
- [ ] `update` with only some fields keeps the others.
- [ ] A full round trip works with a [fake sync adapter](../backends/custom.md#a-fake-adapter-for-tests): local insert is pushed; a pulled change appears in `getMany`.
