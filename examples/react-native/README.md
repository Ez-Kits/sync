# Example: React Native

A todo list in Expo that works offline and syncs with a Durable Object.

Package: [`@ez-kits/sync-client-react-native`](../../packages/client-react-native)

## What it shows

- `sync.ts` opens one client for the whole app and syncs while the app is on screen.
- `sync.ts` also keeps the todos in a table, described with Drizzle.
- `App.tsx` shows a live Drizzle query with `useLiveQuery`. Changes from other devices arrive by themselves.
- Turn on airplane mode, add some todos, and turn it off again: the app counts the writes that wait, then sends them.

## Run it

You need Xcode or Android Studio, [set up for React Native](https://reactnative.dev/docs/set-up-your-environment). Start the server of the [Durable Object example](../sync-durable-object):

```bash
cd examples/sync-durable-object && vp run dev:worker
```

Then install the packages and the app from this folder. It is not part of the repository's workspace, so it uses npm:

```bash
npm install
npm run ios       # or: npm run android
```

It does not run in Expo Go, because the engine is native code. Open it in two simulators to see them sync.
