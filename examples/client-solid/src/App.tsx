import { desc, eq } from "drizzle-orm";
import { createSignal, For, Show } from "solid-js";
import { todos, type Todo } from "./db/schema.ts";
import { syncClient, useLiveQuery, usePendingWrites } from "./sync.ts";

const filters = ["all", "active", "done"] as const;

// Writes always go through the client's collections, so EzSync records them.
const { todos: collection } = syncClient.collections;

export function App() {
  return (
    <>
      <h1>Todos with Solid</h1>
      <p class="hint">
        Signals over a local SQLite database. Reload, or open a second tab: every tab stays current.
      </p>
      <AddTodo />
      <TodoList />
      <PendingWrites />
    </>
  );
}

function AddTodo() {
  const [title, setTitle] = createSignal("");

  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (!title().trim()) return;
    await collection.insert({
      id: crypto.randomUUID(),
      title: title().trim(),
      completed: false,
      updatedAt: Date.now(),
    });
    setTitle("");
  }

  return (
    <form onSubmit={add}>
      <input
        name="title"
        aria-label="New todo"
        placeholder="What needs doing?"
        value={title()}
        onInput={(event) => setTitle(event.currentTarget.value)}
      />
      <button>Add</button>
    </form>
  );
}

function TodoList() {
  const [filter, setFilter] = createSignal<(typeof filters)[number]>("all");

  // Updates whenever `todos` changes, in this tab or any other. It reads `filter()`, so a new
  // filter reruns it too.
  const list = useLiveQuery({
    collections: ["todos"],
    query: (db) => {
      const select = db.select().from(todos);
      const filtered =
        filter() === "all" ? select : select.where(eq(todos.completed, filter() === "done"));
      return filtered.orderBy(desc(todos.updatedAt));
    },
  });

  return (
    <>
      <nav>
        <For each={filters}>
          {(value) => (
            <button
              aria-pressed={filter() === value ? "true" : "false"}
              onClick={() => setFilter(value)}
            >
              {value[0]!.toUpperCase() + value.slice(1)}
            </button>
          )}
        </For>
      </nav>
      <Show when={list.isPending && !list.data}>
        <p class="hint">Opening the database…</p>
      </Show>
      <ul>
        {/* Every result has new row objects. The key keeps the element of a row. */}
        <For each={list.data ?? []} keyed={(todo) => todo.id}>
          {(todo) => <TodoItem todo={todo()} />}
        </For>
      </ul>
    </>
  );
}

function TodoItem(props: { todo: Todo }) {
  return (
    <li class={{ done: props.todo.completed }}>
      <input
        type="checkbox"
        aria-label={`Complete ${props.todo.title}`}
        checked={props.todo.completed}
        onChange={() =>
          collection.update({
            id: props.todo.id,
            completed: !props.todo.completed,
            updatedAt: Date.now(),
          })
        }
      />
      <span>{props.todo.title}</span>
      <button onClick={() => collection.delete(props.todo.id)}>Delete</button>
    </li>
  );
}

/** Writes not yet confirmed by a backend. With no sync adapter, local writes are not queued. */
function PendingWrites() {
  const pending = usePendingWrites();
  return <p class="hint">Pending writes: {pending.total}</p>;
}
