import { desc, eq } from "drizzle-orm";
import { useState, type FormEvent } from "react";
import { todos, type Todo } from "./db/schema.ts";
import { SyncClientProvider, useLiveQuery, usePendingWrites, useSyncClient } from "./sync.ts";

type Filter = "all" | "active" | "done";

export function App() {
  return (
    <SyncClientProvider>
      <h1>Todos with React</h1>
      <p className="hint">
        Hooks over a local SQLite database. Reload, or open a second tab: every tab stays current.
      </p>
      <TodoList />
      <PendingWrites />
    </SyncClientProvider>
  );
}

function TodoList() {
  const client = useSyncClient();
  const [filter, setFilter] = useState<Filter>("all");
  const [title, setTitle] = useState("");

  // Re-renders whenever `todos` changes, in this tab or any other. `deps` re-runs it on a new filter.
  const { data = [], isPending } = useLiveQuery({
    collections: ["todos"],
    query: (db) => {
      const select = db.select().from(todos);
      const filtered =
        filter === "all" ? select : select.where(eq(todos.completed, filter === "done"));
      return filtered.orderBy(desc(todos.updatedAt));
    },
    deps: [filter],
  });

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    // Writes always go through client.collections, so EzSync records them.
    await client.collections.todos.insert({
      id: crypto.randomUUID(),
      title: title.trim(),
      completed: false,
      updatedAt: Date.now(),
    });
    setTitle("");
  }

  return (
    <>
      <form onSubmit={add}>
        <input
          name="title"
          aria-label="New todo"
          placeholder="What needs doing?"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <button>Add</button>
      </form>
      <nav>
        {(["all", "active", "done"] as const).map((value) => (
          <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {value[0]!.toUpperCase() + value.slice(1)}
          </button>
        ))}
      </nav>
      {isPending ? <p className="hint">Opening the database…</p> : null}
      <ul>
        {data.map((todo) => (
          <TodoItem key={todo.id} todo={todo} />
        ))}
      </ul>
    </>
  );
}

function TodoItem({ todo }: { todo: Todo }) {
  const client = useSyncClient();
  return (
    <li className={todo.completed ? "done" : ""}>
      <input
        type="checkbox"
        aria-label={`Complete ${todo.title}`}
        checked={todo.completed}
        onChange={(event) =>
          client.collections.todos.update({
            id: todo.id,
            completed: event.target.checked,
            updatedAt: Date.now(),
          })
        }
      />
      <span>{todo.title}</span>
      <button onClick={() => client.collections.todos.delete(todo.id)}>Delete</button>
    </li>
  );
}

/** Writes not yet confirmed by a backend. With no sync adapter, local writes are not queued. */
function PendingWrites() {
  const { total } = usePendingWrites();
  return <p className="hint">Pending writes: {total}</p>;
}
