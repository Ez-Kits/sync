import type { CollectionPullState } from "../sync-handler";

/** The pull state of several collections at once. */
export interface PullStateSummary<TCollectionName extends string = string> {
  /** Every collection's local data can be shown. */
  available: boolean;
  /** Every collection caught up. */
  caughtUp: boolean;
  /** `true` when any collection has remote data, `false` once all answered none. */
  hasRemoteData: boolean | undefined;
  /** Summed; `total` only once every collection has one. */
  progress: { pulled: number; total: number | undefined };
  /** Each collection's own state. */
  collections: Record<TCollectionName, CollectionPullState>;
}

/**
 * Combine the pull state of `collections`, or of every collection in `state`. A function may read
 * reactive state, for a framework that tracks it.
 */
export function summarizePullState<TAll extends string, N extends TAll = TAll>(
  state: Record<TAll, CollectionPullState>,
  collections?: readonly N[] | (() => readonly N[] | undefined),
): PullStateSummary<N> {
  const names =
    (typeof collections === "function" ? collections() : collections) ??
    (Object.keys(state) as N[]);
  const states = names.map((name) => state[name]);
  const answers = states.map(({ hasRemoteData }) => hasRemoteData);
  const totals = states.map(({ progress }) => progress.total);
  return {
    available: states.every(({ available }) => available),
    caughtUp: states.every(({ caughtUp }) => caughtUp),
    hasRemoteData: answers.includes(true)
      ? true
      : answers.every((answer) => answer === false)
        ? false
        : undefined,
    progress: {
      pulled: states.reduce((sum, { progress }) => sum + progress.pulled, 0),
      total: totals.every((total) => total !== undefined)
        ? totals.reduce((sum, total) => sum + total!, 0)
        : undefined,
    },
    collections: Object.fromEntries(names.map((name) => [name, state[name]])) as Record<
      N,
      CollectionPullState
    >,
  };
}
