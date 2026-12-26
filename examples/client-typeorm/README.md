# Example: TypeORM

The same todo list, with a TypeORM entity and repository queries instead of Drizzle.

Package: [`@ez-kits/sync-client-typeorm-adapter`](../../packages/client-typeorm)

## What it shows

- The entity is a decorated class; `defineTypeOrmCollection` takes it and its primary key.
- Reads use `db.repositories.todos.find(...)` inside `client.liveQuery`.
- `tsconfig.json` turns on `experimentalDecorators` and `emitDecoratorMetadata`, and the entity file imports `reflect-metadata`.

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

- `src/db/entities.ts`: the entity
- `src/db/migrations.ts`: creates the table (do not use TypeORM's `synchronize`)
- `src/sync.ts`: the collection and the client
- `src/main.ts`: the page
