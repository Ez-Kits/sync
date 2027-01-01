import { make, pretend, type Stage } from "ez-demo";
import { signInAs } from "firebase/auth";
import { type ComponentType, createElement, type ReactNode } from "react";
import { newTodo } from "~/todos";

/** The app, which the guide puts on the page itself. */
export async function showApp(stage: Stage) {
  stage.add(make("div", "mounted block")).id = "root";
  await import("./set-up/src/main");
}

export async function firstSync() {
  const { SyncClientProvider } = await import("./set-up/src/sync");
  const { Spinner, Onboarding } = await import("./files/src/App");
  const { default: OpenTodos } = await import("./read-data-with-uselivequery/src/example");
  const { default: Todos } = await import("./show-the-first-sync/src/example");
  const { default: SyncController } = await import("./start-sync/src/example");
  pretend({ Spinner, Onboarding, OpenTodos });
  return {
    Todos: wrap(SyncClientProvider, Todos),
    SyncController: wrap(SyncClientProvider, SyncController),
  };
}

export async function userRoot() {
  const sync = await import("./one-client-per-user/src/sync");
  const { default: Root } = await import("./one-client-per-user/src/example");
  pretend({ SyncClientProvider: sync.SyncClientProvider, App: userApp(sync), SignIn });
  return Root;
}

function wrap(Provider: ComponentType<{ children: ReactNode }>, Inside: ComponentType) {
  return () => createElement(Provider, null, createElement(Inside));
}

type Hooks = Pick<
  typeof import("./one-client-per-user/src/sync"),
  "useSyncClient" | "useLiveQuery"
>;

/** A small app for the signed-in user, made with that user's own hooks. */
function userApp({ useSyncClient, useLiveQuery }: Hooks) {
  return function App() {
    const client = useSyncClient();
    const { data = [] } = useLiveQuery({
      collections: ["todos"],
      query: (db, schema) => db.select().from(schema.todos),
    });
    return (
      <div className="app">
        <div className="row">
          <button type="button" onClick={() => client.collections.todos.insert(newTodo())}>
            Add for this user
          </button>
          <button type="button" onClick={() => signInAs(null)}>
            Sign out
          </button>
        </div>
        <ul>
          {data.map((todo) => (
            <li key={todo.id}>{todo.title}</li>
          ))}
        </ul>
      </div>
    );
  };
}

function SignIn() {
  return (
    <div className="row">
      <button type="button" onClick={() => signInAs("ada")}>
        Sign in as Ada
      </button>
      <button type="button" onClick={() => signInAs("grace")}>
        Sign in as Grace
      </button>
    </div>
  );
}
