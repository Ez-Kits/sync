---
title: Vue, Svelte and other frameworks
description: Connect a live query to the state of your framework.
demo: false
---

Only React has a package of its own. In every other framework, use the client directly. It is plain TypeScript, and a live query needs three things from your framework:

1. A place to put the rows, which updates the screen when you replace them.
2. A call to `client.liveQuery` when the component starts.
3. A call to the function that `liveQuery` returns when the component goes away.

Follow steps 1 to 5 of the [TypeScript quick start](../getting-started/quick-start.md) first. Then use one of these components in place of step 6.

## Vue

```vue file=src/App.vue
<script setup lang="ts">
import { onScopeDispose, shallowRef } from "vue";
import { type Todo, todos } from "./db/schema";
import { client } from "./sync";

const rows = shallowRef<Todo[]>([]);
const stop = client.liveQuery({
  collections: ["todos"],
  query: (db) => db.select().from(todos).orderBy(todos.title),
  onData: (data) => (rows.value = data),
});
onScopeDispose(stop);

function add(event: Event) {
  const form = event.target as HTMLFormElement;
  const title = String(new FormData(form).get("title"));
  form.reset();
  void client.collections.todos.insert({
    id: crypto.randomUUID(),
    title,
    completed: false,
    updatedAt: Date.now(),
  });
}

function toggle({ id, completed }: Todo) {
  void client.collections.todos.update({ id, completed: !completed, updatedAt: Date.now() });
}
</script>

<template>
  <form @submit.prevent="add">
    <input name="title" aria-label="New todo" required />
    <button>Add</button>
  </form>
  <ul>
    <li v-for="todo in rows" :key="todo.id">
      <input type="checkbox" :checked="todo.completed" @change="toggle(todo)" />
      {{ todo.title }}
      <button @click="client.collections.todos.delete(todo.id)">Delete</button>
    </li>
  </ul>
</template>
```

`shallowRef` is enough, because each result is a new array. A deep `ref` would wrap every row in a proxy.

## Svelte

```svelte file=src/App.svelte
<script lang="ts">
  import { type Todo, todos } from "./db/schema";
  import { client } from "./sync";

  let rows = $state.raw<Todo[]>([]);

  $effect(() =>
    client.liveQuery({
      collections: ["todos"],
      query: (db) => db.select().from(todos).orderBy(todos.title),
      onData: (data) => (rows = data),
    }),
  );

  function add(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const title = String(new FormData(form).get("title"));
    form.reset();
    void client.collections.todos.insert({
      id: crypto.randomUUID(),
      title,
      completed: false,
      updatedAt: Date.now(),
    });
  }
</script>

<form onsubmit={add}>
  <input name="title" aria-label="New todo" required />
  <button>Add</button>
</form>
<ul>
  {#each rows as todo (todo.id)}
    <li>
      <input
        type="checkbox"
        checked={todo.completed}
        onchange={() =>
          client.collections.todos.update({
            id: todo.id,
            completed: !todo.completed,
            updatedAt: Date.now(),
          })}
      />
      {todo.title}
      <button onclick={() => client.collections.todos.delete(todo.id)}>Delete</button>
    </li>
  {/each}
</ul>
```

An `$effect` stops the live query by itself, because `client.liveQuery` returns the function that stops it. `$state.raw` keeps the rows as plain objects. This is Svelte 5.

## Any other framework

The pattern is the same everywhere:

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
> Create the client once, in a module such as `src/sync.ts`, and not in a component. When your framework renders on a server, load that module in the browser only. See [Next.js and server rendering](server-rendering.md).

## Next

- [Read data](reading-data.md): queries, joins and unchanged results.
- [Syncing](syncing.md): sync status, pending writes and the first download.
