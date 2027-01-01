<script setup lang="ts">
import { signInAs } from "firebase/auth";
</script>

<template>
  <div class="row">
    <button type="button" @click="signInAs('ada')">Sign in as Ada</button>
    <button type="button" @click="signInAs('grace')">Sign in as Grace</button>
  </div>
</template>
