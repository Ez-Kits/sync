# Example: conflict resolution

Two devices change the same todo while offline. Pick a policy on each device and see what it keeps. Uses the same in-memory REST backend as the `client-core` example.

Package: [`@ez-kits/sync-client-conflict-resolution`](../../packages/client-conflict-resolution)

## What it shows

- The ready-made policies: `lastWriteWins`, `mergeFields`, `localWins` and `remoteWins`. Each device saves its pick in `localStorage`.
- A policy kept in a variable takes the data map as a type argument (`lastWriteWins<DataMap>`), so `local` and `remote` stay typed.
- The page lists each conflict this device resolved and what it kept.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp dev
```

Open device a and device b. Add a todo, take both offline, rename it differently on each, then bring a online, then b. Device b shows the conflict, and both end with the same title.

## Files

- `src/sync.ts`: the policies and the resolver
- `src/main.ts`: the policy picker and the conflict log
