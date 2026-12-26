# Example: a custom sync adapter

Sync between devices through your own REST API, with the adapter from [Writing a sync adapter](../../docs/extending/custom-sync-adapter.md). The dev server serves a small in-memory API, so nothing else needs to run.

Package: [`@ez-kits/sync-client-core`](../../packages/client-core)

## What it shows

- `src/rest-sync-adapter.ts` is the guide's adapter, unchanged: it polls `GET /api/sync/<collection>?since=` and pushes with `POST /api/sync`.
- `server/api.ts` is the backend: a change log with cursors, tombstones for deletes, and skipping of event ids it already applied.
- `?device=a` and `?device=b` open separate local databases, as two browsers would.
- "Go offline" calls `client.stopSync()`: writes wait in the outbox, shown on the page, and are pushed on `startSync()`.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp dev
```

Open [device a](http://localhost:5173/?device=a) and [device b](http://localhost:5173/?device=b) side by side. Add a todo on one; it shows on the other within a second.

## Files

- `src/rest-sync-adapter.ts`: the sync adapter
- `server/api.ts`: the backend, as a Vite plugin
- `src/sync.ts`: the client with the adapter
- `src/main.ts`: the page, with the sync status
