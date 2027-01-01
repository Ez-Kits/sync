<script lang="ts">
  import type { SyncClient } from "@ez-kits/sync-client-core";
  import type { ScopedClientLease } from "@ez-kits/sync-client-core/bindings";
  import ScopedClient from "./ScopedClient.svelte";
  import type { ScopedSyncClientProviderProps } from "./types.js";

  type Client = SyncClient<any, any, any>;

  interface Props extends ScopedSyncClientProviderProps {
    clients: { acquire: (scope: string) => ScopedClientLease<Client> };
    contextKey: symbol;
  }

  const { clients, contextKey, scope, fallback, children }: Props = $props();
  let opened = $state.raw<{ scope: string; client: Client } | { scope: string; error: unknown }>();

  $effect(() => {
    const opening = scope;
    let active = true;
    const lease = clients.acquire(opening);
    lease.client.then(
      (client) => {
        if (active) opened = { scope: opening, client };
      },
      (error: unknown) => {
        if (active) opened = { scope: opening, error };
      },
    );
    return () => {
      active = false;
      // This client closes now, so it must not show if its scope comes back.
      opened = undefined;
      lease.release();
    };
  });

  const client = $derived.by(() => {
    // Until the new scope opens, render nothing of the previous one.
    if (opened?.scope !== scope) return undefined;
    if ("error" in opened) throw opened.error;
    return opened.client;
  });
</script>

{#if client}
  {#key client}
    <ScopedClient {client} {contextKey} {children} />
  {/key}
{:else}
  {@render fallback?.()}
{/if}
