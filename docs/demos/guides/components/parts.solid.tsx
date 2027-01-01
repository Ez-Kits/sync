import { pretend, type Stage } from "ez-demo";
import { signInAs } from "firebase/auth";
import { createSignal, For, Show } from "solid-js";
import { newTodo } from "~/todos";

/** Puts the guide's components on one page. */
export async function showApp(stage: Stage) {
  const { default: OpenTodos } = await import("./read-data-with-uselivequery/src/example");
  const { default: SyncLine } = await import("./show-pending-writes/src/example");
  const { RoleBadge, SyncBadge } = await import("./show-sync-status-and-role/src/example");
  const { default: SyncController } = await import("./start-sync/src/example");
  const { default: AddTodo } = await import("./write-data/src/example");

  function App() {
    const [search, setSearch] = createSignal("");
    const [syncs, setSyncs] = createSignal(true);
    return (
      <div class="app">
        <Show when={syncs()}>
          <SyncController />
        </Show>
        <div class="row">
          <AddTodo />
          <button type="button" onClick={() => setSyncs(!syncs())}>
            {syncs() ? "Stop sync" : "Start sync"}
          </button>
          <SyncBadge /> <SyncLine /> <RoleBadge />
        </div>
        <label class="field">
          Search
          <input value={search()} onInput={(event) => setSearch(event.currentTarget.value)} />
        </label>
        <OpenTodos search={search()} />
      </div>
    );
  }
  stage.mount(App, "block");
}

export async function firstSync() {
  const { default: OpenTodos } = await import("./read-data-with-uselivequery/src/example");
  pretend({
    Spinner: () => <p>Waiting for the first rows…</p>,
    Onboarding: () => <p>Nothing on the server yet.</p>,
    OpenTodos,
  });
  const { default: Todos } = await import("./show-the-first-sync/src/example");
  const { default: SyncController } = await import("./start-sync/src/example");
  return { Todos, SyncController };
}

export async function userRoot() {
  const { useSyncClient, useLiveQuery } = await import("./one-client-per-user/src/sync");

  /** A small app for the signed-in user. */
  function App() {
    const client = useSyncClient();
    const todos = useLiveQuery({
      collections: ["todos"],
      query: (db, schema) => db.select().from(schema.todos),
    });
    return (
      <div class="app">
        <div class="row">
          <button type="button" onClick={() => client.collections.todos.insert(newTodo())}>
            Add for this user
          </button>
          <button type="button" onClick={() => signInAs(null)}>
            Sign out
          </button>
        </div>
        <ul>
          <For each={todos.data ?? []} keyed={(todo) => todo.id}>
            {(todo) => <li>{todo().title}</li>}
          </For>
        </ul>
      </div>
    );
  }

  function SignIn() {
    return (
      <div class="row">
        <button type="button" onClick={() => signInAs("ada")}>
          Sign in as Ada
        </button>
        <button type="button" onClick={() => signInAs("grace")}>
          Sign in as Grace
        </button>
      </div>
    );
  }

  pretend({ App, SignIn });
  return (await import("./one-client-per-user/src/example")).default;
}
