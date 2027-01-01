# Example: Solid

The todo list as Solid components, with primitives from `createSyncClientSolid`.

Package: [`@ez-kits/sync-client-solid`](../../packages/client-solid)

## What it shows

- `createSyncClientSolid` returns primitives typed from your collections. No provider is needed.
- `useLiveQuery` updates on every change, and reruns when the `filter` signal that it reads changes.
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

- `src/sync.ts`: the client and primitives
- `src/App.tsx`: the app
