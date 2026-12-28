import { useSyncExternalStore } from "react";
import type { SyncClient } from "./client.ts";
import type { LiveResult } from "./store.ts";
import type { PullState, RowKey, SyncCollection } from "./types.ts";

export type { LiveResult };

/**
 * Every row of a collection, rendered again when one changes, in the order of their keys as text.
 * A row that did not change stays the same object, so a memoized list item does not render again.
 */
export function useRows<Row extends object>(
  client: SyncClient,
  collection: SyncCollection<Row>,
): LiveResult<Row[]> {
  const { liveRows } = client.collection(collection);
  return useSyncExternalStore(liveRows.watch, liveRows.get);
}

/** The row with this key; `data` is `undefined` while there is none. */
export function useRow<Row extends object>(
  client: SyncClient,
  collection: SyncCollection<Row>,
  key: RowKey<Row>,
): LiveResult<Row | undefined> {
  const live = client.collection(collection).liveRowOf(key);
  return useSyncExternalStore(live.watch, live.get);
}

/** How far a collection's download is, such as for a loading screen. */
export function usePullState(client: SyncClient, collection: SyncCollection<any>): PullState {
  const { pullStore } = client.collection(collection);
  return useSyncExternalStore(pullStore.subscribe, pullStore.get);
}

/** How many writes the server has not taken yet, also those it refused. 0 until known. */
export function usePendingWrites(client: SyncClient): number {
  const { pendingStore } = client;
  return useSyncExternalStore(pendingStore.watch, pendingStore.get).data ?? 0;
}
