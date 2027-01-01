<script lang="ts">
  import { setContext, untrack, type Snippet } from "svelte";

  interface Props {
    client: unknown;
    contextKey: symbol;
    children: Snippet;
  }

  const { client, contextKey, children }: Props = $props();
  // Another client remounts this component, so the first value is the only one.
  untrack(() => setContext(contextKey, client));
</script>

{@render children()}
