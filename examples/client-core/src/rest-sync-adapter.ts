import {
  PushRejectedError,
  type ChangeBusEventDataMapFromCollectionConfigMap,
  type CollectionConfigMap,
  type CollectionNames,
  type PullCommitChangesOptions,
  type SyncAdapterFor,
} from "@ez-kits/sync-client-core";

/** One change, as the server sends it. */
interface RemoteChange {
  id: string;
  deleted: boolean;
  /** The full record; absent for deletes. */
  data?: Record<string, unknown>;
  deletedAt?: number;
}

export interface RestSyncAdapterOptions<C extends CollectionConfigMap> {
  baseUrl: string;
  /**
   * The collection configs to sync (the same objects given to the client); each maps to
   * `/sync/<name>`. The adapter takes its types and primary keys from them.
   */
  collections: C;
  /** How often to poll for remote changes. Default 5 seconds. */
  pollIntervalMs?: number;
  /** Headers for every request, e.g. an auth token. */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof fetch;
}

/** The checkpoint of a collection is the server's opaque cursor string. */
export type RestCheckpoint = string;

export function createRestSyncAdapter<C extends CollectionConfigMap>(
  options: RestSyncAdapterOptions<C>,
): SyncAdapterFor<C, RestCheckpoint> {
  type N = CollectionNames<C>;
  type DataMap = ChangeBusEventDataMapFromCollectionConfigMap<C>;
  type PulledEvent = PullCommitChangesOptions<DataMap, N, RestCheckpoint>["changes"][number];

  const { baseUrl, pollIntervalMs = 5000 } = options;
  const collections: N[] = options.collections.map((config) => config.name);
  const primaryKeys = new Map<string, string>(
    options.collections.map((config) => [config.name, String(config.primaryField)]),
  );
  const request = async (path: string, init: RequestInit = {}) => {
    const headers = { "content-type": "application/json", ...(await options.headers?.()) };
    return (options.fetch ?? fetch)(`${baseUrl}${path}`, { ...init, headers });
  };

  const toEvent = (collection: N, change: RemoteChange): PulledEvent =>
    (change.deleted
      ? { type: "delete", collection, id: change.id, deletedAt: change.deletedAt }
      : // Creates and updates are both upserts: send the full record, with its primary key.
        {
          type: "update",
          collection,
          data: { ...change.data, [primaryKeys.get(collection)!]: change.id },
        }) as PulledEvent;

  return {
    // Pushed the events of these collections only.
    collections,
    pull({ checkpoint, commitChanges, onError }) {
      // Pull rule 1: start from the checkpoint EzSync hands over.
      const cursors = { ...checkpoint } as Partial<Record<N, RestCheckpoint>>;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const pollOnce = async () => {
        for (const collection of collections) {
          const since = encodeURIComponent(cursors[collection] ?? "");
          const response = await request(`/sync/${collection}?since=${since}`);
          if (!response.ok) throw new Error(`Pull of ${collection} failed with ${response.status}`);
          const body = (await response.json()) as { changes: RemoteChange[]; cursor: string };
          if (stopped || body.changes.length === 0) continue;
          cursors[collection] = body.cursor;
          // The batch and its checkpoint are committed together, in one transaction.
          commitChanges({
            changes: body.changes.map((change) => toEvent(collection, change)),
            checkpoint: { [collection]: body.cursor } as Partial<Record<N, RestCheckpoint>>,
          });
        }
      };

      const loop = async () => {
        try {
          await pollOnce();
        } catch (error) {
          // EzSync stops this pull and starts a new one from the saved checkpoint, with backoff.
          if (!stopped) onError?.(error);
          return;
        }
        if (!stopped) timer = setTimeout(loop, pollIntervalMs);
      };
      void loop();

      // Pull rule 2: the cleanup stops everything this pull started.
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },

    async push({ events, commitChanges }) {
      const body = events.map((event) => ({
        eventId: event.eventId, // push rule 3: lets the server skip a write it already saved
        collection: event.collection,
        type: event.type,
        id:
          event.type === "delete"
            ? event.id
            : (event.data as Record<string, unknown>)[primaryKeys.get(event.collection)!],
        data: event.type === "delete" ? undefined : event.data,
      }));
      const response = await request("/sync", {
        method: "POST",
        body: JSON.stringify({ events: body }),
      });

      // Refused for good: the same events would be refused again.
      if (response.status === 403 || response.status === 422) {
        throw new PushRejectedError(`The server refused the write (${response.status}).`);
      }
      // Anything else that is not a success is retried with backoff.
      if (!response.ok) throw new Error(`Push failed with ${response.status}`);

      // Push rule 1: acknowledge only what the server saved. This removes it from the outbox.
      await commitChanges({ events });
    },
  };
}
