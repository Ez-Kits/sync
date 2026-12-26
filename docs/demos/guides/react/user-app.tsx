import { signInAs } from "firebase/auth";
import { newTodo } from "~/todos";

type Hooks = Pick<
  typeof import("./one-client-per-user/src/sync"),
  "useSyncClient" | "useLiveQuery"
>;

/** A small app for the signed-in user, made with that user's own hooks. */
export function userApp({ useSyncClient, useLiveQuery }: Hooks) {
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

export function SignIn() {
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
