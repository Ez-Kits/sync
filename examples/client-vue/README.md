# Example: Vue

The todo list as a Vue component, with composables from `createSyncClientVue`.

Package: [`@ez-kits/sync-client-vue`](../../packages/client-vue)

## What it shows

- `createSyncClientVue` returns composables typed from your collections. No provider is needed.
- `useLiveQuery` updates on every change, and reruns when the `filter` ref that it reads changes.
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

- `src/sync.ts`: the client and composables
- `src/App.vue`: the app
