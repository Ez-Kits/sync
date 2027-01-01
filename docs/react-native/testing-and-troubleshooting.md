---
title: Testing and problems in React Native
sidebarTitle: Testing and problems
description: Test your code, and fix the common problems.
---

## Test your components

The engine is native code, so Jest cannot load it. Give your screens the client as a prop or [from a context](accounts.md#give-it-to-your-screens), and test what does not need it: functions that build a row, or components that take rows as props.

```tsx file=TodoRow.test.tsx
import { render, screen } from "@testing-library/react-native";
import { TodoRow } from "./TodoRow";

test("shows the title", async () => {
  await render(<TodoRow todo={{ id: "1", title: "Buy milk", completed: false, updatedAt: 1 }} />);
  expect(screen.getByText("Buy milk")).toBeTruthy();
});
```

## Test with the real engine

Run such tests in the app, on a simulator or a device, with an end-to-end tool such as [Maestro](https://maestro.dev) or [Detox](https://wix.github.io/Detox/). Set `database: null` to keep the data in memory, so that each start of the app begins empty.

## See what sync does

The client does not write a log. Print its events while you develop:

```ts
import { syncClient } from "./sync";

if (__DEV__) syncClient.subscribe((event) => console.log("sync", event));
```

## Writes do not reach the server

1. The client syncs: you called `syncWhileVisible()` or `start()`.
2. An event `failed` says what went wrong, such as a wrong URL or a token function that throws. The client tries again by itself.
3. An event `writeRejected` says that the server does not take the write.
4. A server syncs the collection. One that no server lists stays on the device.
5. The Android emulator reaches a server on your computer at `10.0.2.2`, and the iOS simulator at `localhost`. A real phone needs the computer's address.

## The app stops at the start, or a native module is missing

- **Expo Go cannot run it.** Make a development build with `npx expo run:ios` or `npx expo run:android`.
- **Build the app again** after you install or update the package. Reloading the JavaScript is not enough.
- **On iOS, run `npx pod-install`** in an app without Expo. React Native's experimental setup without CocoaPods is not supported yet.

## A warning says that the database was opened again

One client per file. In development, Fast Refresh can run the file that creates your client again. The new client then closes the old one, and the warning tells you so. If you did not change a file, you create the client inside a component: move it out, or open it in an effect as in [Accounts](accounts.md#give-it-to-your-screens).

## Changes from another device do not appear

- The app syncs only while it is on screen. Writes made before that are safe, and are sent when the app is open again.
- The record may have an unsent change on this device, which wins by default. See [Decide conflicts](conflicts-and-rejected-writes.md#decide-conflicts).
- A live query runs again only for the collections in its `collections` list.

## What does not work in React Native

`@ez-kits/sync-client-core` is the web client. It needs WebAssembly, which React Native does not have. Packages that build on it do not run in React Native either, such as `@ez-kits/sync-client-drizzle-adapter`, `@ez-kits/sync-client-typeorm-adapter`, `@ez-kits/sync-client-firebase` and `@ez-kits/sync-client-react`.
