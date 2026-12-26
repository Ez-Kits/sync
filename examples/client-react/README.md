# Example: React

The todo list as React components, with hooks from `createSyncClientReact`.

Package: [`@ez-kits/sync-client-react`](../../packages/client-react)

## What it shows

- `createSyncClientReact` returns a provider and hooks typed from your collections.
- `useLiveQuery` re-renders on every change; `deps` re-runs the query when the filter changes.
- `usePendingWrites` shows the writes not yet confirmed by a backend.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp dev
```

Open a second tab: both stay current.

## Files

- `src/sync.ts`: the client, provider and hooks
- `src/App.tsx`: the components
