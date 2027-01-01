---
title: Other frameworks
description: Connect a live query to the state of a framework without a package, such as Angular or Lit.
demo: false
---

React, Vue, Svelte and Solid have [a package of their own](components.md). In every other framework, use the client directly. It is plain TypeScript, and a live query needs three things from your framework:

1. A place to put the rows, which updates the screen when you replace them.
2. A call to `client.liveQuery` when the component starts.
3. A call to the function that `liveQuery` returns when the component goes away.

Follow steps 1 to 5 of the [TypeScript quick start](../getting-started/quick-start.md) first. Then the pattern is the same everywhere:


```ts
const stop = client.liveQuery({
  collections: ["todos"],
  query: (db) => db.select().from(todos),
  onData: (rows) => setRows(rows), // your framework's state
  onError: (error) => console.error(error),
});

// When the component goes away:
stop();
```

`client.subscribeStatus`, `client.subscribePendingWrites` and `client.subscribePullState` work the same way: they call your function with the current state and after every change, and return a function that stops them.

> [!TIP]
> Create the client once, in a module such as `src/sync.ts`, and not in a component. When your framework renders on a server, load that module in the browser only. See [Server rendering](server-rendering.md).

## Next

- [Read data](reading-data.md): queries, joins and unchanged results.
- [Syncing](syncing.md): sync status, pending writes and the first download.
