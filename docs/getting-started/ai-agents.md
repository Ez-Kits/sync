---
title: Rules for AI agents
description: What a coding agent has to know before it adds Ez Sync to an app.
---

These rules prevent the most common mistakes in an app that uses Ez Sync. Give this page to your coding agent, or copy the sections for your platform into the file that it reads.

## On every platform

- The web client and the native libraries have **different APIs**. Use only the pages and the package of the app's platform. Never import `@ez-kits/sync-client-core` in a React Native app.
- Write through a **collection**. A write with SQL or an ORM skips the outbox, so it never syncs.
- Use string ids, such as a random UUID. Never use an auto-increment number.
- Leave foreign keys out of the synced tables on the device.
- Ez Sync creates **its own** tables (`ez_sync_*`). Never write to them, and never use that prefix.
- The server must accept the same write twice, and must check who is asking.
- Give each user a database of their own.

## Web, Electron and Tauri

- A working setup has four parts: **collections**, a **DB storage**, a **DB adapter** of the same dialect, and a **sync client**. A **sync adapter** is optional. Without it, the app is local only.
- Pass the **same collections** to the DB adapter and to `createSyncClient`, or to the function of your framework's package: `createSyncClientReact`, `createSyncClientVue`, `createSyncClientSvelte` or `createSyncClientSolid`.
- Write with `client.collections.<name>.insert`, `update`, `upsert` or `delete`. Read with `client.liveQuery` or `useLiveQuery`. Never write with `dbAdapter.db`.
- The app creates its own tables, in the `open` function of the storage worker. See [Create your tables](../guides/database-schema.md).
- On the page, never send `BEGIN` or `COMMIT`, and never call `db.transaction()` of Drizzle. Use `client.transaction()` or `dbAdapter.transaction()`.
- A `resolveConflict` function must not query the database. It runs inside a transaction and would deadlock.
- A write made while no sync adapter is set is never sent later. Save the old rows again after you add one.
- In React, list the props and state that the `query` of `useLiveQuery` reads in its `deps` option. The `query` itself does not have to be stable. Vue, Svelte and Solid have no `deps`: they track what `query` reads before its first `await`.
- In Svelte and Solid, never destructure what `useLiveQuery`, `usePendingWrites` and `usePullState` return. In Vue, the fields are refs.
- Only Vue 3.5, Svelte 5 with runes and Solid 2 or newer are supported.
- Only one tab, the **leader**, syncs. `client.role` tells which one this is. That is expected, not a bug.
- With server rendering, load the module that creates the client in the browser only. See [Server rendering](../guides/server-rendering.md).
- In Electron, the database is in the main process, and the client in the window. In Tauri, the database is in the Rust plugin. See [Electron](../guides/electron.md) and [Tauri](../guides/tauri.md).

## React Native

- Use `@ez-kits/sync-client-react-native`, and nothing else from Ez Sync. It has native code, so it does not run in Expo Go.
- Create the client with `createSyncClientReactNative`, and take the hooks from its result. Do not pass them a client, and add no provider. With one database for each user, use `createScopedSyncClientReactNative` and its `SyncClientProvider`. See [Accounts](../react-native/accounts.md).
- Tables are optional. To query with SQL or Drizzle, declare them in `migrations`. Never edit a step that users have. Add a new one.
- Read with `useLiveQuery` or `syncClient.query`. They take SQL, or a Drizzle query. See [React Native](../react-native/quick-start.md).
- There is no Firebase adapter. Sync with a Durable Object, or [write an adapter](../react-native/own-server.md).

## iOS

- Use the Swift package `EzSync`. A row is a struct that conforms to `SyncRecord`. See [iOS](../ios/quick-start.md).
- Open one client for each file, and keep it as long as the user is signed in. Opening the same file twice fails.
- Never hide errors with `try?`. A failed write is not saved.
- Tables are optional. To query with SQL, declare them in `migrations`. Never edit a step that users have. Add a new one.
- There is no Firebase adapter. Sync with a `DurableObject`, or [write an adapter](../ios/own-server.md).

## Android

- Use `org.ez-kits:ezsync-android`. A row is a `@Serializable` data class. See [Android](../android/quick-start.md).
- Open one client for each file, in the `Application` or a singleton, and not in an activity. Opening the same file twice fails.
- Tables are optional. To query with SQL, declare them in `migrations`. Never edit a step that users have. Add a new one.
- There is no Firebase adapter. Sync with a `DurableObject`, or [write an adapter](../android/own-server.md).

When a page and the published types disagree, trust the types.
