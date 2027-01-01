<script lang="ts">
  const { useTodos }: { useTodos: () => { data?: { title: string }[] } } = $props();
  // svelte-ignore state_referenced_locally
  const list = useTodos();
</script>

{list.data?.map((row) => row.title).join(",")}
