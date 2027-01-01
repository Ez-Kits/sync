<script setup lang="ts">
// A small app for the signed-in user.
import { signInAs } from "firebase/auth";
import { newTodo } from "~/todos";
import { useLiveQuery, useSyncClient } from "./sync";

const client = useSyncClient();
const { data } = useLiveQuery({
  collections: ["todos"],
  query: (db, schema) => db.select().from(schema.todos),
});
</script>

<template>
  <div class="app">
    <div class="row">
      <button type="button" @click="client.collections.todos.insert(newTodo())">
        Add for this user
      </button>
      <button type="button" @click="signInAs(null)">Sign out</button>
    </div>
    <ul>
      <li v-for="todo in data" :key="todo.id">{{ todo.title }}</li>
    </ul>
  </div>
</template>
