---
title: Read data
description: Read records, run ORM queries and keep the page up to date.
buildsOn: [getting-started/quick-start]
---

You have four ways to read, from simplest to most powerful.

| Way                          | Use it for                                      | Updates by itself? |
| ---------------------------- | ----------------------------------------------- | ------------------ |
| `collections.<name>.get`     | one record by primary key                       | no                 |
| `collections.<name>.getMany` | every record of a collection                    | no                 |
| `client.query`               | any ORM query, answered once                    | no                 |
| `client.liveQuery`           | any ORM query (filters, sorting, joins, counts) | **yes**            |

All reads wait until the database is ready, so you can call them right after creating the client.

## Simple reads

```ts
const todo = await client.collections.todos.get(id); // rejects if the record does not exist
const all = await client.collections.todos.getMany();

// Any ORM query, once. Rejects when the query fails or the database cannot open.
const open = await client.query((db, schema) => db.select().from(schema.todos));
```

## Live queries

A live query runs your ORM query now, then again every time one of its collections changes: after a local write in any tab, and after remote changes are pulled.

```ts
const stop = client.liveQuery({
  collections: ["todos"], // re-run only when these change; leave out to re-run on any change
  query: (db, schema) => db.select().from(schema.todos),
  onData: (rows) => render(rows),
  onError: (error) => showError(error),
});

// Later, when the view goes away:
stop();
```

- `query` receives the ORM's query builder (`db`) and the schema (`schema`, your tables or entities by collection name). It may return a value or a promise.
- `onData` is called with the first result, then only when a result differs from the last one. See [Unchanged results](#unchanged-results).
- `onError` is called when a run fails, also when the database cannot open. The next change runs the query again, and its first success reaches `onData` even if the rows are the same as before, so you can tell it recovered. Without `onError`, the failure surfaces as an unhandled rejection.
- `collections` is optional but recommended: without it, the query re-runs on changes to **any** collection.
- The return value stops the live query. Once stopped, it delivers nothing further: a run still in flight calls neither `onData` nor `onError`.
- Only one run happens at a time, so results always arrive in order. Any number of changes during a run lead to one more run after it.

### Unchanged results

A query re-runs on any change to its collections, even when its rows were not touched. A result equal to the last one is not delivered, so nothing downstream re-renders.

By default results are compared by value: arrays, plain objects, class instances (such as TypeORM entities), dates, binary data, maps and sets. Pass `isEqual` to decide yourself, for example when results are large and a version column says enough:

```ts
client.liveQuery({
  collections: ["todos"],
  query: (db, schema) => db.select().from(schema.todos),
  isEqual: (previous, next) =>
    previous.length === next.length &&
    previous.every((todo, index) => todo.updatedAt === next[index]?.updatedAt),
  onData: render,
});
```

Two things to keep in mind with the default comparison:

- **Return a new result from each run.** A `query` that returns the same object each time, mutated in place, always compares equal to itself and is delivered only once. Don't mutate a result you received either: it is what the next run compares with.
- **What it cannot see.** A class's `#private` fields are not compared. Values whose state is hidden, such as a `RegExp`, an `Error` or a function, are equal only to themselves, so a result holding a new one each run is always delivered.

### With Drizzle

`db` is a Drizzle database. Both the SQL-like API and the relational query API work:

```ts
import { and, desc, eq, like, sql } from "drizzle-orm";
import { todos } from "./db/schema";

// SQL-like
client.liveQuery({
  collections: ["todos"],
  query: (db) =>
    db
      .select()
      .from(todos)
      .where(and(eq(todos.completed, false), like(todos.title, "%milk%")))
      .orderBy(desc(todos.updatedAt))
      .limit(50),
  onData: render,
});

// Relational queries: available for every collection without writing defineRelations
client.liveQuery({
  collections: ["todos"],
  query: (db) =>
    db.query.todos.findMany({
      where: { completed: false },
      orderBy: { updatedAt: "desc" },
      limit: 50,
    }),
  onData: render,
});

// Aggregates
client.liveQuery({
  collections: ["todos"],
  query: (db) => db.select({ count: sql<number>`count(*)` }).from(todos),
  onData: ([row]) => showCount(Number(row?.count ?? 0)),
});
```

To use relations between collections (`with: { ... }`), pass your own `relations` from `defineRelations` to the adapter. See the [Drizzle adapter reference](../api/drizzle-adapter.md#relations).

### With TypeORM

`db` is a TypeORM `DataSource` with a typed `repositories` map, one repository per collection:

```ts
import { Like } from "typeorm";

client.liveQuery({
  collections: ["todos"],
  query: (db) =>
    db.repositories.todos.find({
      where: { completed: false, title: Like("%milk%") },
      order: { updatedAt: "DESC" },
      take: 50,
    }),
  onData: render,
});
```

You can also use `db.getRepository(Todo)`, `db.createQueryBuilder()` or `db.query(sql)`.

## Listen to changes without querying

`client.subscribe` tells you **what** changed, without running a query. It is useful for logging, notifications or cache invalidation.

```ts
// Every change of every collection
const stop = client.subscribe((events) => console.log(events));

// One collection, or a list of collections
client.subscribe("todos", (events) => {
  for (const event of events) {
    if (event.type === "delete") console.log("deleted", event.id);
    else console.log(event.type, event.data);
  }
});

// Only writes made in this tab, or only changes that came from elsewhere
client.subscribe("todos", onLocal, { stream: "local" });
client.subscribe(["todos", "projects"], onRemote, { stream: "remote" });
```

Each event is `{ type: "create" | "update", collection, data }` or `{ type: "delete", collection, id, deletedAt? }`. `stream` defaults to `"both"`:

- `"local"`: writes made through `client.collections` **in this tab**.
- `"remote"`: everything else: changes pulled from the backend, and writes made in **other tabs**.

## Reads are local

Every read hits the **local** database, never the network. Data from the backend appears after it has been pulled. If a just-installed app shows an empty list, sync has not pulled yet: call `client.startSync()` (see [Syncing](syncing.md)).

## Do not write with the ORM

Reading through `db` is fine. Writing through it is not: such writes skip the outbox and are never synced. Use [`client.collections`](collections-and-writes.md) for writes.

## Next

- [Use it in your components](components.md): `useLiveQuery` for React, Vue, Svelte and Solid.
- [Create your tables](database-schema.md): create the tables you query.
