---
title: Rules for AI agents
description: What a coding agent has to know before it adds Ez Sync to an app.
---

These rules prevent the most common mistakes in an app that uses Ez Sync. Give this page to your coding agent, or copy the rules into the file that it reads.

- A working setup always has four parts: **collections**, a **DB storage**, a **DB adapter** of the same dialect, and a **sync client**. A **sync adapter** is optional. Without it, the app is local only.
- Pass the **same collections** to the DB adapter and to `createSyncClient` or `createSyncClientReact`.
- Write through `client.collections.<name>.insert`, `update` or `delete`. A write with the ORM (`dbAdapter.db`) skips the outbox, so it never syncs.
- Ez Sync creates **its own** tables (`ez_sync_*`). The app creates **its own** tables, usually in the `open` function of the storage worker. See [Your database schema](../guides/database-schema.md).
- Never send `BEGIN` or `COMMIT` yourself, and never call `db.transaction()` of Drizzle. Use `dbAdapter.transaction()` or `dbStorage.transaction()`.
- A `resolveConflict` function must not query the database. It runs inside a transaction and would deadlock.
- In React, list the props and state that the `query` of `useLiveQuery` reads in its `deps` option, like the dependencies of `useEffect`. The `query` itself does not have to be stable.
- Only one tab, the **leader**, syncs. `client.role` tells which one this is. That is expected, not a bug.
- The type definitions live in `packages/*/src`. When a page and the source disagree, trust the source and fix the page.
