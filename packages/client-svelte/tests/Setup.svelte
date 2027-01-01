<script lang="ts">
  // Runs `setup` in a component.
  const { setup }: { setup: () => void } = $props();
  // svelte-ignore state_referenced_locally
  setup();
</script>
