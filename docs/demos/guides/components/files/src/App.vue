<script setup lang="ts">
// Puts the guide's components on one page.
import { ref } from "vue";
import OpenTodos from "../../read-data-with-uselivequery/src/OpenTodos.vue";
import SyncLine from "../../show-pending-writes/src/SyncLine.vue";
import SyncBadge from "../../show-sync-status-and-role/src/SyncBadge.vue";
import SyncController from "../../start-sync/src/SyncController.vue";
import AddTodo from "../../write-data/src/AddTodo.vue";

const search = ref("");
const syncs = ref(true);
</script>

<template>
  <div class="app">
    <SyncController v-if="syncs" />
    <div class="row">
      <AddTodo />
      <button type="button" @click="syncs = !syncs">{{ syncs ? "Stop sync" : "Start sync" }}</button>
      <SyncBadge /> <SyncLine />
    </div>
    <label class="field">Search <input v-model="search" /></label>
    <OpenTodos :search="search" />
  </div>
</template>
