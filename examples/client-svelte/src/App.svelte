<script lang="ts">
  import { desc, eq } from "drizzle-orm";
  import { todos } from "./db/schema.ts";
  import { syncClient, useLiveQuery, usePendingWrites } from "./sync.ts";

  const filters = ["all", "active", "done"] as const;
  let filter = $state<(typeof filters)[number]>("all");
  let title = $state("");

  // Updates whenever `todos` changes, in this tab or any other. It reads `filter`, so a new
  // filter reruns it too.
  const list = useLiveQuery({
    collections: ["todos"],
    query: (db) => {
      const select = db.select().from(todos);
      const filtered =
        filter === "all" ? select : select.where(eq(todos.completed, filter === "done"));
      return filtered.orderBy(desc(todos.updatedAt));
    },
  });

  /** Writes not yet confirmed by a backend. With no sync adapter, local writes are not queued. */
  const pending = usePendingWrites();

  // Writes always go through the client's collections, so EzSync records them.
  const { todos: collection } = syncClient.collections;

  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    await collection.insert({
      id: crypto.randomUUID(),
      title: title.trim(),
      completed: false,
      updatedAt: Date.now(),
    });
    title = "";
  }
</script>

<h1>Todos with Svelte</h1>
<p class="hint">
  Runes over a local SQLite database. Reload, or open a second tab: every tab stays current.
</p>
<form onsubmit={add}>
  <input bind:value={title} name="title" aria-label="New todo" placeholder="What needs doing?" />
  <button>Add</button>
</form>
<nav>
  {#each filters as value (value)}
    <button aria-pressed={filter === value} onclick={() => (filter = value)}>
      {value[0]!.toUpperCase() + value.slice(1)}
    </button>
  {/each}
</nav>
{#if list.isPending && !list.data}
  <p class="hint">Opening the database…</p>
{/if}
<ul>
  {#each list.data ?? [] as todo (todo.id)}
    <li class={{ done: todo.completed }}>
      <input
        type="checkbox"
        aria-label={`Complete ${todo.title}`}
        checked={todo.completed}
        onchange={() =>
          collection.update({ id: todo.id, completed: !todo.completed, updatedAt: Date.now() })}
      />
      <span>{todo.title}</span>
      <button onclick={() => collection.delete(todo.id)}>Delete</button>
    </li>
  {/each}
</ul>
<p class="hint">Pending writes: {pending.total}</p>
