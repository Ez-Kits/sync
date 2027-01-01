<script lang="ts">
  // Shows a number that is new for each mount.
  const { mounted }: { mounted: () => number } = $props();
  // svelte-ignore state_referenced_locally
  const mount = mounted();
</script>

mount {mount}
