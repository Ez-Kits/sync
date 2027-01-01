<script setup lang="ts">
import { desc, eq } from "drizzle-orm";
import { ref } from "vue";
import { todos } from "./db/schema.ts";
import { syncClient, useLiveQuery, usePendingWrites } from "./sync.ts";

const filters = ["all", "active", "done"] as const;
const filter = ref<(typeof filters)[number]>("all");
const title = ref("");

// Updates whenever `todos` changes, in this tab or any other. It reads `filter`, so a new filter
// reruns it too.
const { data, isPending } = useLiveQuery({
  collections: ["todos"],
  query: (db) => {
    const select = db.select().from(todos);
    const filtered =
      filter.value === "all" ? select : select.where(eq(todos.completed, filter.value === "done"));
    return filtered.orderBy(desc(todos.updatedAt));
  },
});

/** Writes not yet confirmed by a backend. With no sync adapter, local writes are not queued. */
const { total: pendingWrites } = usePendingWrites();

// Writes always go through the client's collections, so EzSync records them.
const { todos: collection } = syncClient.collections;

async function add() {
  if (!title.value.trim()) return;
  await collection.insert({
    id: crypto.randomUUID(),
    title: title.value.trim(),
    completed: false,
    updatedAt: Date.now(),
  });
  title.value = "";
}
</script>

<template>
  <h1>Todos with Vue</h1>
  <p class="hint">
    Composables over a local SQLite database. Reload, or open a second tab: every tab stays current.
  </p>
  <form @submit.prevent="add">
    <input v-model="title" name="title" aria-label="New todo" placeholder="What needs doing?" />
    <button>Add</button>
  </form>
  <nav>
    <button
      v-for="value in filters"
      :key="value"
      :aria-pressed="filter === value"
      @click="filter = value"
    >
      {{ value[0]!.toUpperCase() + value.slice(1) }}
    </button>
  </nav>
  <p v-if="isPending && !data" class="hint">Opening the database…</p>
  <ul>
    <li v-for="todo in data" :key="todo.id" :class="{ done: todo.completed }">
      <input
        type="checkbox"
        :aria-label="`Complete ${todo.title}`"
        :checked="todo.completed"
        @change="
          collection.update({ id: todo.id, completed: !todo.completed, updatedAt: Date.now() })
        "
      />
      <span>{{ todo.title }}</span>
      <button @click="collection.delete(todo.id)">Delete</button>
    </li>
  </ul>
  <p class="hint">Pending writes: {{ pendingWrites }}</p>
</template>
