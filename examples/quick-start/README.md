# Example: Quick start

The finished project of the [quick start](../../docs/getting-started/quick-start.md): a todo list in plain TypeScript, on a local SQLite database, with no backend. It uses the published packages, so you can copy the folder and start your own app from it.

## Run it

Copy it to your computer:

```bash
npx giget@latest gh:Ez-Kits/sync/examples/quick-start my-todos
cd my-todos
npm install
npm run dev
```

In a clone of this repository, run the last two commands in this folder. It is not part of the workspace, so it uses npm.

Add a few todos and reload: they are still there. Open a second tab: both stay current.

## Files

- `src/db/schema.ts`: the table
- `src/db/migrations.ts`: creates the table
- `src/db/worker.ts` and `src/db/storage.ts`: the storage engine
- `src/sync.ts`: the collection and the client
- `src/main.ts` and `index.html`: the page

The code is the one of the guide. Change both together.
