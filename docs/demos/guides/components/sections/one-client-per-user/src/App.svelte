<script lang="ts">
  // A small app for the signed-in user.
  import { signInAs } from "firebase/auth";
  import { newTodo } from "~/todos";
  import { useLiveQuery, useSyncClient } from "./sync";

  const client = useSyncClient();
  const todos = useLiveQuery({
    collections: ["todos"],
    query: (db, schema) => db.select().from(schema.todos),
  });
</script>

<div class="app">
  <div class="row">
    <button type="button" onclick={() => client.collections.todos.insert(newTodo())}>
      Add for this user
    </button>
    <button type="button" onclick={() => signInAs(null)}>Sign out</button>
  </div>
  <ul>
    {#each todos.data ?? [] as todo (todo.id)}
      <li>{todo.title}</li>
    {/each}
  </ul>
</div>
