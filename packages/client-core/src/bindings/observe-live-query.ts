import type { CollectionConfigMap, CollectionNames } from "../collection";
import type { BaseDBAdapter } from "../db-adapter";
import type { SyncClient } from "../sync-client";

export interface LiveQueryState<TResult> {
  /** The last successful result: kept when a run fails, and while changed inputs load. */
  data: TResult | undefined;
  /** `true` until the first answer, and again after an input changed. Not while it reruns. */
  isPending: boolean;
  /** Why the last run failed; cleared by the next success or a changed input. */
  error: Error | undefined;
}

/**
 * Call `read` at once, in the framework's tracking context. Call `changed` when reactive state
 * that `read` used changes. Returns a function that stops tracking.
 */
export type TrackReads = (read: () => void, changed: () => void) => () => void;

export interface ObserveLiveQueryOptions<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TResult,
> {
  /** A function may read reactive state: when the names it returns change, the query restarts. */
  collections?: CollectionNames<C>[] | (() => CollectionNames<C>[] | undefined);
  query: (db: DB["queryBuilder"], schema: DB["querySchema"]) => TResult | PromiseLike<TResult>;
  isEqual?: (previous: TResult, next: TResult) => boolean;
  track: TrackReads;
  onState: (state: LiveQueryState<TResult>) => void;
}

/**
 * A live query for a framework with signals: it restarts when reactive state that `query` reads
 * changes, or when `collections` returns other names. Only what `query` reads before its first
 * `await` is tracked. Returns a stop function.
 */
export function observeLiveQuery<
  C extends CollectionConfigMap,
  DB extends BaseDBAdapter<C, any, any>,
  TCheckpoint,
  TResult,
>(
  client: SyncClient<C, DB, TCheckpoint>,
  { collections, query, isEqual, track, onState }: ObserveLiveQueryOptions<C, DB, TResult>,
): () => void {
  let state: LiveQueryState<TResult> = { data: undefined, error: undefined, isPending: true };
  let stop!: () => void;
  let names = typeof collections === "function" ? undefined : collections;
  /** Set when `collections` threw. The query then fails with it. */
  let namesFailure: { error: unknown } | undefined;
  let stopTrackingNames = () => {};

  const setState = (next: LiveQueryState<TResult>) => {
    state = next;
    onState(next);
  };

  const restart = () => {
    stop();
    setState({ data: state.data, error: undefined, isPending: true });
    start();
  };

  const readNames = (read: () => CollectionNames<C>[] | undefined) => {
    stopTrackingNames();
    stopTrackingNames = track(
      () => {
        try {
          names = read();
          namesFailure = undefined;
        } catch (error) {
          namesFailure = { error };
        }
      },
      () => {
        const previous = namesFailure ?? names?.join("\0");
        readNames(read);
        if (previous !== (namesFailure ?? names?.join("\0"))) restart();
      },
    );
  };

  const start = () => {
    let stopped = false;
    let stopTracking = () => {};

    const unsubscribe = client.liveQuery<TResult>({
      collections: names,
      isEqual,
      query: (db, schema) => {
        // The client still makes a run that it was preparing. Tracking it would never end.
        if (stopped) throw new Error("The live query was stopped");
        stopTracking();
        let answer!: () => TResult | PromiseLike<TResult>;
        stopTracking = track(() => {
          try {
            if (namesFailure) throw namesFailure.error;
            const result = query(db, schema);
            answer = () => result;
          } catch (error) {
            answer = () => {
              throw error;
            };
          }
        }, restart);
        return answer();
      },
      onData: (data) => setState({ data, error: undefined, isPending: false }),
      onError: (reason) =>
        setState({
          data: state.data,
          error: reason instanceof Error ? reason : new Error(String(reason)),
          isPending: false,
        }),
    });
    stop = () => {
      stopped = true;
      stopTracking();
      unsubscribe();
    };
  };

  if (typeof collections === "function") readNames(collections);
  start();
  return () => {
    stopTrackingNames();
    stop();
  };
}
