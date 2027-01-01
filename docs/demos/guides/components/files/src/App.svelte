<script lang="ts">
  // Puts the guide's components on one page.
  import OpenTodos from "../../read-data-with-uselivequery/src/OpenTodos.svelte";
  import SyncLine from "../../show-pending-writes/src/SyncLine.svelte";
  import SyncBadge from "../../show-sync-status-and-role/src/SyncBadge.svelte";
  import SyncController from "../../start-sync/src/SyncController.svelte";
  import AddTodo from "../../write-data/src/AddTodo.svelte";

  let search = $state("");
  let syncs = $state(true);
</script>

<div class="app">
  {#if syncs}<SyncController />{/if}
  <div class="row">
    <AddTodo />
    <button type="button" onclick={() => (syncs = !syncs)}>
      {syncs ? "Stop sync" : "Start sync"}
    </button>
    <SyncBadge /> <SyncLine />
  </div>
  <label class="field">Search <input bind:value={search} /></label>
  <OpenTodos {search} />
</div>
