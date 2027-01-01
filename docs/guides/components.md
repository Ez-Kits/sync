---
title: Use it in your components
description: Read and write your data from React, Vue, Svelte or Solid components.
buildsOn: [getting-started/quick-start, backends/custom]
---

Ez Sync has a package for React, Vue, Svelte and Solid. Each one has the same functions, which keep your components up to date with the local database. New to Ez Sync? The [quick start with components](../getting-started/quick-start-components.md) builds a whole app with them.

```bash framework=react
npm install @ez-kits/sync-client-react
```

```bash framework=vue
npm install @ez-kits/sync-client-vue
```

```bash framework=svelte
npm install @ez-kits/sync-client-svelte
```

```bash framework=solid
npm install @ez-kits/sync-client-solid
```

:::only{react}
It needs React 19.
:::

:::only{vue}
It needs Vue 3.5 or newer.
:::

:::only{svelte}
It needs Svelte 5.46.4 or newer, and works in components that use runes.
:::

:::only{solid}
It needs Solid 2. For Solid 1, [use the client directly](other-frameworks.md).
:::

## Set up

This function takes **exactly the same options** as `createSyncClient`. It creates the client, and returns functions that know the types of your collections. Call it once, in a module of its own:

```ts framework=react file=src/sync.ts
import { createSyncClientReact } from "@ez-kits/sync-client-react";

export const {
  syncClient,
  SyncClientProvider,
  useSyncClient,
  useLiveQuery,
  usePendingWrites,
  usePullState,
} = createSyncClientReact({
  collections: [todosCollection],
  dbAdapter,
  syncAdapter, // optional
});
```

```ts framework=vue file=src/sync.ts
import { createSyncClientVue } from "@ez-kits/sync-client-vue";

export const {
  syncClient,
  useSyncClient,
  useLiveQuery,
  usePendingWrites,
  usePullState,
} = createSyncClientVue({
  collections: [todosCollection],
  dbAdapter,
  syncAdapter, // optional
});
```

```ts framework=svelte file=src/sync.ts
import { createSyncClientSvelte } from "@ez-kits/sync-client-svelte";

export const {
  syncClient,
  useSyncClient,
  useLiveQuery,
  usePendingWrites,
  usePullState,
} = createSyncClientSvelte({
  collections: [todosCollection],
  dbAdapter,
  syncAdapter, // optional
});
```

```ts framework=solid file=src/sync.ts
import { createSyncClientSolid } from "@ez-kits/sync-client-solid";

export const {
  syncClient,
  useSyncClient,
  useLiveQuery,
  usePendingWrites,
  usePullState,
} = createSyncClientSolid({
  collections: [todosCollection],
  dbAdapter,
  syncAdapter, // optional
});
```

:::only{react}
Wrap your app in the provider:

```tsx framework=react file=src/main.tsx
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SyncClientProvider } from "./sync";

createRoot(document.getElementById("root")!).render(
  <SyncClientProvider>
    <App />
  </SyncClientProvider>,
);
```
:::

:::only{vue,svelte,solid}
There is no provider to add. The functions work in every component that imports them.
:::

| Returned value | What it is |
| --- | --- |
| `syncClient` | The sync client itself. Use it outside components, for example in an auth listener. |
| `useSyncClient()` | Returns the client inside a component. |
| `useLiveQuery(opts)` | Runs a live query. Gives you `data`, `isPending` and `error`. |
| `usePendingWrites()` | Follows the writes that the backend has not confirmed yet. |
| `usePullState()` | Follows the first download. |

:::only{react}
`SyncClientProvider` is the provider component. With one client it is optional: the hooks use `syncClient` without it too. Up to version 0.4.2 of `@ez-kits/sync-client-react`, they throw outside it.
:::

:::only{vue}
Call the `use` functions in `<script setup>`. They stop by themselves when the component goes away. What they return are refs, so you can destructure it.
:::

:::only{svelte}
Call the `use` functions at the top of a component's `<script>`. They stop by themselves when the component goes away.

> [!WARNING]
> **Do not destructure what they return.** Write `const todos = useLiveQuery(...)` and read `todos.data`. `const { data } = useLiveQuery(...)` keeps the first value forever.
:::

:::only{solid}
Call the `use` functions in the body of a component. They stop by themselves when the component goes away.

> [!WARNING]
> **Do not destructure what they return.** Write `const todos = useLiveQuery(...)` and read `todos.data`, as you do with props. `const { data } = useLiveQuery(...)` keeps the first value forever.
:::

## Read data with `useLiveQuery`

```tsx framework=react
import { useLiveQuery } from "./sync";

function OpenTodos({ search }: { search: string }) {
  const { data, isPending, error } = useLiveQuery({
    collections: ["todos"],
    query: (db) =>
      db.query.todos.findMany({
        where: { completed: false, ...(search ? { title: { like: `%${search}%` } } : {}) },
        orderBy: { updatedAt: "desc" },
      }),
    // The props and state `query` reads: a change reruns it at once.
    deps: [search],
  });

  if (!data) return error ? <p>Could not load: {error.message}</p> : <p>Loading…</p>;
  return (
    <ul>
      {data.map((todo) => (
        <li key={todo.id}>{todo.title}</li>
      ))}
    </ul>
  );
}
```

```vue framework=vue file=src/OpenTodos.vue
<script setup lang="ts">
import { useLiveQuery } from "./sync";

const props = defineProps<{ search: string }>();

const { data, error } = useLiveQuery({
  collections: ["todos"],
  query: (db) =>
    db.query.todos.findMany({
      where: {
        completed: false,
        ...(props.search ? { title: { like: `%${props.search}%` } } : {}),
      },
      orderBy: { updatedAt: "desc" },
    }),
});
</script>

<template>
  <ul v-if="data">
    <li v-for="todo in data" :key="todo.id">{{ todo.title }}</li>
  </ul>
  <p v-else-if="error">Could not load: {{ error.message }}</p>
  <p v-else>Loading…</p>
</template>
```

```svelte framework=svelte file=src/OpenTodos.svelte
<script lang="ts">
  import { useLiveQuery } from "./sync";

  const { search }: { search: string } = $props();

  const todos = useLiveQuery({
    collections: ["todos"],
    query: (db) =>
      db.query.todos.findMany({
        where: { completed: false, ...(search ? { title: { like: `%${search}%` } } : {}) },
        orderBy: { updatedAt: "desc" },
      }),
  });
</script>

{#if todos.data}
  <ul>
    {#each todos.data as todo (todo.id)}
      <li>{todo.title}</li>
    {/each}
  </ul>
{:else if todos.error}
  <p>Could not load: {todos.error.message}</p>
{:else}
  <p>Loading…</p>
{/if}
```

```tsx framework=solid
import { For, Show } from "solid-js";
import { useLiveQuery } from "./sync";

function OpenTodos(props: { search: string }) {
  const todos = useLiveQuery({
    collections: ["todos"],
    query: (db) =>
      db.query.todos.findMany({
        where: {
          completed: false,
          ...(props.search ? { title: { like: `%${props.search}%` } } : {}),
        },
        orderBy: { updatedAt: "desc" },
      }),
  });

  return (
    <Show
      when={todos.data}
      fallback={<p>{todos.error ? `Could not load: ${todos.error.message}` : "Loading…"}</p>}
    >
      <ul>
        <For each={todos.data} keyed={(todo) => todo.id}>
          {(todo) => <li>{todo().title}</li>}
        </For>
      </ul>
    </Show>
  );
}
```

- `query` gets the ORM query builder and the schema, exactly like [`client.liveQuery`](reading-data.md#live-queries).
- `data` is `undefined` until the first result arrives. After that it is the last successful result. It stays when a run fails, and while the query loads for a new `search`.
- `isPending` is `true` until the first answer (a result or an error), and again as soon as an input such as `search` changes. Runs after a write do not touch it.
- `error` is set when a run fails, next to the last good `data`. The next success or a changed input clears it. As above, check `data` before you replace the screen with an error, so that a passing failure does not blank it.
- A write that leaves the result unchanged updates nothing on the screen. The comparison is by value. Pass `isEqual` to replace it. See [Unchanged results](reading-data.md#unchanged-results).

### When an input changes

:::only{react}
> [!TIP]
> **List what `query` reads in `deps`.** `query` need not be stable: each run uses the latest function, and a new function alone does not restart the live query. When a value in `deps` changes (compared with `Object.is`, like `useEffect` dependencies), the live query reruns at once. A value missing from `deps` is only picked up on the next change of the watched collections. `collections` may be a new array each render; it is compared by content.
:::

:::only{vue}
The query reruns at once when a ref, a prop or other reactive state that it reads changes. You do not list them anywhere. Vue sees only what `query` reads **before its first `await`**, so read the rest into a variable first. Read props as `props.search`, or destructure them in `defineProps`.
:::

:::only{svelte}
The query reruns at once when `$state`, a prop or other reactive state that it reads changes. You do not list them anywhere. Svelte sees only what `query` reads **before its first `await`**, so read the rest into a variable first.
:::

:::only{solid}
The query reruns at once when a signal, a prop or other reactive state that it reads changes. You do not list them anywhere. Solid sees only what `query` reads **before its first `await`**, so read the rest into a variable first.
:::

## Write data

Use the client from `useSyncClient()`:

```tsx framework=react
function AddTodo() {
  const client = useSyncClient();
  return (
    <button
      onClick={() =>
        client.collections.todos.insert({
          id: crypto.randomUUID(),
          title: "New todo",
          completed: false,
          updatedAt: Date.now(),
        })
      }
    >
      Add
    </button>
  );
}
```

```vue framework=vue file=src/AddTodo.vue
<script setup lang="ts">
import { useSyncClient } from "./sync";

const client = useSyncClient();

function add() {
  return client.collections.todos.insert({
    id: crypto.randomUUID(),
    title: "New todo",
    completed: false,
    updatedAt: Date.now(),
  });
}
</script>

<template>
  <button @click="add">Add</button>
</template>
```

```svelte framework=svelte file=src/AddTodo.svelte
<script lang="ts">
  import { useSyncClient } from "./sync";

  const client = useSyncClient();

  function add() {
    return client.collections.todos.insert({
      id: crypto.randomUUID(),
      title: "New todo",
      completed: false,
      updatedAt: Date.now(),
    });
  }
</script>

<button onclick={add}>Add</button>
```

```tsx framework=solid
import { useSyncClient } from "./sync";

function AddTodo() {
  const client = useSyncClient();
  return (
    <button
      onClick={() =>
        client.collections.todos.insert({
          id: crypto.randomUUID(),
          title: "New todo",
          completed: false,
          updatedAt: Date.now(),
        })
      }
    >
      Add
    </button>
  );
}
```

You do not need to refresh anything after a write. Every live query that uses the collection runs again by itself, in every tab.

## Start sync

If sync should always run, call `syncClient.startSync()` once in `src/sync.ts`. To run it only while a part of your app is on the screen, start it from a component:

```tsx framework=react
function SyncController() {
  const client = useSyncClient();
  useEffect(() => {
    client.startSync();
    return () => client.stopSync();
  }, [client]);
  return null;
}
```

```vue framework=vue file=src/SyncController.vue
<script setup lang="ts">
import { onMounted, onUnmounted } from "vue";
import { useSyncClient } from "./sync";

const client = useSyncClient();
onMounted(() => client.startSync());
onUnmounted(() => client.stopSync());
</script>

<template>
  <slot />
</template>
```

```svelte framework=svelte file=src/SyncController.svelte
<script lang="ts">
  import { useSyncClient } from "./sync";

  const client = useSyncClient();
  $effect(() => {
    client.startSync();
    return () => client.stopSync();
  });
</script>
```

```tsx framework=solid
import { onSettled } from "solid-js";
import { useSyncClient } from "./sync";

function SyncController() {
  const client = useSyncClient();
  onSettled(() => {
    client.startSync();
    return () => client.stopSync();
  });
  return null;
}
```

## Show sync status and role

`subscribeStatus` and `subscribeRole` call your function right away and after every change. They return a function that stops them:

```tsx framework=react
function SyncBadge() {
  const client = useSyncClient();
  const [status, setStatus] = useState("stopped");
  useEffect(() => client.subscribeStatus((event) => setStatus(event.status)), [client]);
  return <span className={`badge badge-${status}`}>{status}</span>;
}

function RoleBadge() {
  const client = useSyncClient();
  const [role, setRole] = useState(client.role);
  useEffect(() => client.subscribeRole(setRole), [client]);
  return <small>{role === "leader" ? "This tab syncs" : "Synced by another tab"}</small>;
}
```

```vue framework=vue file=src/SyncBadge.vue
<script setup lang="ts">
import { onUnmounted, ref } from "vue";
import { useSyncClient } from "./sync";

const client = useSyncClient();
const status = ref("stopped");
const role = ref(client.role);
onUnmounted(client.subscribeStatus((event) => (status.value = event.status)));
onUnmounted(client.subscribeRole((next) => (role.value = next)));
</script>

<template>
  <span :class="`badge badge-${status}`">{{ status }}</span>
  <small>{{ role === "leader" ? "This tab syncs" : "Synced by another tab" }}</small>
</template>
```

```svelte framework=svelte file=src/SyncBadge.svelte
<script lang="ts">
  import { useSyncClient } from "./sync";

  const client = useSyncClient();
  let status = $state("stopped");
  let role = $state(client.role);
  $effect(() => client.subscribeStatus((event) => (status = event.status)));
  $effect(() => client.subscribeRole((next) => (role = next)));
</script>

<span class={`badge badge-${status}`}>{status}</span>
<small>{role === "leader" ? "This tab syncs" : "Synced by another tab"}</small>
```

```tsx framework=solid
import { createSignal, onSettled } from "solid-js";
import { useSyncClient } from "./sync";

function SyncBadge() {
  const client = useSyncClient();
  const [status, setStatus] = createSignal("stopped");
  onSettled(() => client.subscribeStatus((event) => setStatus(event.status)));
  return <span class={`badge badge-${status()}`}>{status()}</span>;
}

function RoleBadge() {
  const client = useSyncClient();
  const [role, setRole] = createSignal(client.role);
  onSettled(() => client.subscribeRole((next) => setRole(next)));
  return <small>{role() === "leader" ? "This tab syncs" : "Synced by another tab"}</small>;
}
```

## Show pending writes

`usePendingWrites` follows the outbox (see [Pending writes](syncing.md#pending-writes)):

```tsx framework=react
function SyncLine() {
  const { total, rejected, isPending } = usePendingWrites();
  if (isPending) return null;
  if (rejected) return <small>{rejected} changes were rejected</small>;
  return <small>{total ? `${total} changes waiting for signal` : "Synced"}</small>;
}
```

```vue framework=vue file=src/SyncLine.vue
<script setup lang="ts">
import { usePendingWrites } from "./sync";

const { total, rejected, isPending } = usePendingWrites();
</script>

<template>
  <template v-if="!isPending">
    <small v-if="rejected">{{ rejected }} changes were rejected</small>
    <small v-else>{{ total ? `${total} changes waiting for signal` : "Synced" }}</small>
  </template>
</template>
```

```svelte framework=svelte file=src/SyncLine.svelte
<script lang="ts">
  import { usePendingWrites } from "./sync";

  const writes = usePendingWrites();
</script>

{#if writes.rejected}
  <small>{writes.rejected} changes were rejected</small>
{:else if !writes.isPending}
  <small>{writes.total ? `${writes.total} changes waiting for signal` : "Synced"}</small>
{/if}
```

```tsx framework=solid
import { Show } from "solid-js";
import { usePendingWrites } from "./sync";

function SyncLine() {
  const writes = usePendingWrites();
  return (
    <Show when={!writes.isPending}>
      <Show
        when={writes.rejected}
        fallback={
          <small>{writes.total ? `${writes.total} changes waiting for signal` : "Synced"}</small>
        }
      >
        <small>{writes.rejected} changes were rejected</small>
      </Show>
    </Show>
  );
}
```

## Show the first sync

`usePullState` follows the pull (see [First sync and pull state](syncing.md#first-sync-and-pull-state)). Show the list as soon as data is `available`, and never wait for `caughtUp`:

```tsx framework=react
function Todos() {
  const { available, hasRemoteData, caughtUp, progress } = usePullState(["todos"]);
  if (!available) return <Spinner />;
  if (hasRemoteData === false) return <Onboarding />;
  return (
    <>
      <OpenTodos search="" /> {/* a live query: fills in as the pull commits */}
      {!caughtUp && progress.total !== undefined && (
        <small>
          Downloading {progress.pulled} of {progress.total}…
        </small>
      )}
    </>
  );
}
```

```vue framework=vue file=src/Todos.vue
<script setup lang="ts">
import Onboarding from "./Onboarding.vue";
import OpenTodos from "./OpenTodos.vue";
import Spinner from "./Spinner.vue";
import { usePullState } from "./sync";

const { available, hasRemoteData, caughtUp, progress } = usePullState(["todos"]);
</script>

<template>
  <Spinner v-if="!available" />
  <Onboarding v-else-if="hasRemoteData === false" />
  <template v-else>
    <!-- A live query: fills in as the pull commits -->
    <OpenTodos search="" />
    <small v-if="!caughtUp && progress.total !== undefined">
      Downloading {{ progress.pulled }} of {{ progress.total }}…
    </small>
  </template>
</template>
```

```svelte framework=svelte file=src/Todos.svelte
<script lang="ts">
  import Onboarding from "./Onboarding.svelte";
  import OpenTodos from "./OpenTodos.svelte";
  import Spinner from "./Spinner.svelte";
  import { usePullState } from "./sync";

  const pull = usePullState(["todos"]);
</script>

{#if !pull.available}
  <Spinner />
{:else if pull.hasRemoteData === false}
  <Onboarding />
{:else}
  <!-- A live query: fills in as the pull commits -->
  <OpenTodos search="" />
  {#if !pull.caughtUp && pull.progress.total !== undefined}
    <small>Downloading {pull.progress.pulled} of {pull.progress.total}…</small>
  {/if}
{/if}
```

```tsx framework=solid
import { Match, Show, Switch } from "solid-js";
import { usePullState } from "./sync";

function Todos() {
  const pull = usePullState(["todos"]);
  return (
    <Switch
      fallback={
        <>
          <OpenTodos search="" /> {/* a live query: fills in as the pull commits */}
          <Show when={!pull.caughtUp && pull.progress.total !== undefined}>
            <small>
              Downloading {pull.progress.pulled} of {pull.progress.total}…
            </small>
          </Show>
        </>
      }
    >
      <Match when={!pull.available}>
        <Spinner />
      </Match>
      <Match when={pull.hasRemoteData === false}>
        <Onboarding />
      </Match>
    </Switch>
  );
}
```

## One client per user

When each user syncs their own data (a Firestore path for each user, or a query that filters by user), give each user a local database of their own too. Then switching users never mixes rows, pending writes or checkpoints. See [Accounts](accounts.md) for what to do on sign-out.

First, write a function that makes the options of one user's client:

```ts file=src/user-config.ts
export function createUserConfig(uid: string) {
  const dbStorage = createSqlJsDBStorage({
    key: `todos:${uid}`, // tabs of the same user share this database
    engineOptions: { indexedDBName: `todos-sqljs:${uid}` },
    worker: () => new Worker(new URL("./db/worker.ts", import.meta.url), { type: "module" }),
  });
  return {
    collections: [todosCollection],
    dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections: [todosCollection] }),
    syncAdapter: createFirestoreSyncAdapter({
      db: firestore,
      collections: [
        defineFirestoreCollectionSyncAdapterConfig({
          collectionConfig: todosCollection,
          collectionPath: `users/${uid}/todos`,
          ...todoHandlers,
        }),
      ],
    }),
  };
}
```

Collections, handlers and conflict rules stay outside the function. Only what depends on the user goes in it.

Then make the functions from it. This time there is a provider, which opens one client for each **scope**, and no `syncClient`:

```ts framework=react file=src/sync.ts
import { createScopedSyncClientReact } from "@ez-kits/sync-client-react";
import { createUserConfig } from "./user-config";

export const { SyncClientProvider, useSyncClient, useLiveQuery } = createScopedSyncClientReact({
  createConfig: createUserConfig,
});
```

```ts framework=vue file=src/sync.ts
import { createScopedSyncClientVue } from "@ez-kits/sync-client-vue";
import { createUserConfig } from "./user-config";

export const { SyncClientProvider, useSyncClient, useLiveQuery } = createScopedSyncClientVue({
  createConfig: createUserConfig,
});
```

```ts framework=svelte file=src/sync.ts
import { createScopedSyncClientSvelte } from "@ez-kits/sync-client-svelte";
import { createUserConfig } from "./user-config";

export const { SyncClientProvider, useSyncClient, useLiveQuery } = createScopedSyncClientSvelte({
  createConfig: createUserConfig,
});
```

```ts framework=solid file=src/sync.ts
import { createScopedSyncClientSolid } from "@ez-kits/sync-client-solid";
import { createUserConfig } from "./user-config";

export const { SyncClientProvider, useSyncClient, useLiveQuery } = createScopedSyncClientSolid({
  createConfig: createUserConfig,
});
```

Show the provider with the current user as its scope:

```tsx framework=react
function Root() {
  const [uid, setUid] = useState<string>();
  useEffect(() => onAuthStateChanged(getAuth(), (user) => setUid(user?.uid)), []);
  if (!uid) return <SignIn />;
  return (
    <SyncClientProvider scope={uid} fallback={<p>Opening your data…</p>}>
      <App />
    </SyncClientProvider>
  );
}
```

```vue framework=vue file=src/Root.vue
<script setup lang="ts">
import { getAuth, onAuthStateChanged } from "firebase/auth";
import { onUnmounted, ref } from "vue";
import App from "./App.vue";
import SignIn from "./SignIn.vue";
import { SyncClientProvider } from "./sync";

const uid = ref<string>();
onUnmounted(onAuthStateChanged(getAuth(), (user) => (uid.value = user?.uid)));
</script>

<template>
  <SignIn v-if="!uid" />
  <SyncClientProvider v-else :scope="uid">
    <App />
    <template #fallback><p>Opening your data…</p></template>
  </SyncClientProvider>
</template>
```

```svelte framework=svelte file=src/Root.svelte
<script lang="ts">
  import { getAuth, onAuthStateChanged } from "firebase/auth";
  import App from "./App.svelte";
  import SignIn from "./SignIn.svelte";
  import { SyncClientProvider } from "./sync";

  let uid = $state<string>();
  $effect(() => onAuthStateChanged(getAuth(), (user) => (uid = user?.uid)));
</script>

{#if uid}
  <SyncClientProvider scope={uid}>
    <App />
    {#snippet fallback()}<p>Opening your data…</p>{/snippet}
  </SyncClientProvider>
{:else}
  <SignIn />
{/if}
```

```tsx framework=solid
import { getAuth, onAuthStateChanged } from "firebase/auth";
import { createSignal, onSettled, Show } from "solid-js";
import { SyncClientProvider } from "./sync";

function Root() {
  const [uid, setUid] = createSignal<string>();
  onSettled(() => onAuthStateChanged(getAuth(), (user) => setUid(user?.uid)));
  return (
    <Show when={uid()} fallback={<SignIn />}>
      {(user) => (
        <SyncClientProvider scope={user()} fallback={<p>Opening your data…</p>}>
          <App />
        </SyncClientProvider>
      )}
    </Show>
  );
}
```

- **Switching users** closes the previous client and starts `<App />` again with the new one. The functions work exactly as above, inside the provider.
- **Pending writes are kept.** A user's unpushed writes stay in their database, and are pushed the next time that user signs in.
- **Switch only once the user is signed in**, so that security rules do not reject the first pushes.
- **Every tab must switch.** Firebase Auth shares its state between tabs, so a scope from `onAuthStateChanged` covers this. A switch of your own can use the `storage` event, as the examples do.

:::only{react}
When the database cannot open, the provider throws to the nearest error boundary.
:::

:::only{vue}
When the database cannot open, the provider throws. Catch it with `onErrorCaptured` in a parent component.
:::

:::only{svelte}
When the database cannot open, the provider throws. Put it in a `<svelte:boundary>` to show a message instead.
:::

:::only{solid}
When the database cannot open, the provider throws. Put it in an `<Errored>` to show a message instead.
:::

## Notes

- Without a provider for each user, the client is created when its module loads, before the first component. That is intended: the database starts as early as possible.
- To show a message when that database cannot open, `await dbStorage.ready` before you start your app, and catch its error.
- When your framework renders on a server, load `src/sync.ts` in the browser only. See [Server rendering](server-rendering.md).

:::only{react}
- `StrictMode` is fine. The client lives outside React, so double-mounting does not create a second client.
- A complete app is in [examples/todo-react-drizzle-firestore](https://github.com/Ez-Kits/sync/tree/main/examples/todo-react-drizzle-firestore) (Drizzle) and [examples/todo-react-typeorm-firestore](https://github.com/Ez-Kits/sync/tree/main/examples/todo-react-typeorm-firestore) (TypeORM). Both use one client per account, with an account switcher.
:::

:::only{vue}
- A small app to copy is in [examples/client-vue](https://github.com/Ez-Kits/sync/tree/main/examples/client-vue).
:::

:::only{svelte}
- A small app to copy is in [examples/client-svelte](https://github.com/Ez-Kits/sync/tree/main/examples/client-svelte).
:::

:::only{solid}
- A small app to copy is in [examples/client-solid](https://github.com/Ez-Kits/sync/tree/main/examples/client-solid).
:::
