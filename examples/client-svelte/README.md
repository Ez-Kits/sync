# Example: Svelte

The todo list as a Svelte component, with functions from `createSyncClientSvelte`.

Package: [`@ez-kits/sync-client-svelte`](../../packages/client-svelte)

## What it shows

- `createSyncClientSvelte` returns functions typed from your collections. No provider is needed.
- `useLiveQuery` updates on every change, and reruns when the `filter` state that it reads changes.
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

- `src/sync.ts`: the client and functions
- `src/App.svelte`: the app
