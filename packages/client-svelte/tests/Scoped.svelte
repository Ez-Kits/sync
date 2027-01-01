<script lang="ts">
  import type { Component } from "svelte";
  import type { ScopedSyncClientProviderProps } from "../src";

  interface Props {
    SyncClientProvider: Component<ScopedSyncClientProviderProps>;
    Content: Component;
    scope: string;
    withFallback: boolean;
  }
  const { SyncClientProvider, Content, scope, withFallback }: Props = $props();
</script>

{#snippet opening()}opening{/snippet}

<svelte:boundary>
  <SyncClientProvider {scope} fallback={withFallback ? opening : undefined}>
    <Content />
  </SyncClientProvider>
  {#snippet failed(error)}{(error as Error).message}{/snippet}
</svelte:boundary>
