import {
  lastWriteWins,
  localWins,
  mergeFields,
  remoteWins,
} from "@ez-kits/sync-client-conflict-resolution";
import {
  createSyncClient,
  type ChangeBusEventDataMapFromCollectionConfigMap,
  type ConflictResolution,
} from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { todos } from "./db/schema.ts";
import { dbStorage, device } from "./db/storage.ts";
import { createRestSyncAdapter } from "./rest-sync-adapter.ts";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

const collections = [todosCollection];

/** The record types of the collections: a policy kept in a variable needs them to stay typed. */
type DataMap = ChangeBusEventDataMapFromCollectionConfigMap<typeof collections>;

/** The ready-made policies. Each device picks one, so you can compare them side by side. */
const policies = {
  // The newer `updatedAt` wins. A good default for most apps.
  lastWriteWins: lastWriteWins<DataMap>({
    getLocalVersion: (local) => local?.updatedAt,
    getRemoteVersion: (remote) =>
      remote.type === "delete" ? remote.deletedAt : remote.data.updatedAt,
    onMissingVersion: "local",
    onTie: "local",
  }),
  // Keep both sides' work: the longer title, and done if either side finished it.
  mergeFields: mergeFields<DataMap>({
    fields: {
      title: (local, remote) => (String(local).length >= String(remote).length ? local : remote),
      completed: (local, remote) => Boolean(local) || Boolean(remote),
    },
    onMissingLocal: "remote",
    onRemoteDelete: "remote",
  }),
  // This device's unpushed writes always win.
  localWins: localWins<DataMap>(),
  // The backend's version always wins; this device's unpushed writes to the record are dropped.
  remoteWins: remoteWins<DataMap>(),
} satisfies Record<string, ConflictResolution<DataMap>>;

export type PolicyName = keyof typeof policies;

export const policyNames: Record<PolicyName, string> = {
  lastWriteWins: "Last write wins",
  mergeFields: "Merge fields",
  localWins: "Local wins",
  remoteWins: "Remote wins",
};

const saved = localStorage.getItem(`policy-${device}`);
export const policy: PolicyName =
  saved && saved in policies ? (saved as PolicyName) : "lastWriteWins";

/** A log of the conflicts this device resolved, for the page to show. Kept in memory only. */
interface ConflictEntry {
  policy: PolicyName;
  local: string;
  remote: string;
  decision: string;
}

export const conflicts = (() => {
  const entries: ConflictEntry[] = [];
  const listeners = new Set<(entries: ConflictEntry[]) => void>();
  return {
    add(entry: ConflictEntry) {
      entries.unshift(entry);
      for (const listener of listeners) listener(entries);
    },
    subscribe(listener: (entries: ConflictEntry[]) => void) {
      listeners.add(listener);
      listener(entries);
    },
  };
})();

const describe = (record: { title?: unknown; completed?: unknown } | undefined) =>
  record ? `"${String(record.title)}"${record.completed ? " (done)" : ""}` : "nothing";

export const client = createSyncClient({
  collections,
  dbAdapter: createDrizzleSqliteDBAdapter({ dbStorage, collections }),
  syncAdapter: createRestSyncAdapter({ baseUrl: "/api", collections, pollIntervalMs: 1000 }),
  // Called when a pulled change hits a record that has local writes not yet pushed.
  resolveConflict: async (context) => {
    const decision = await policies[policy](context);
    const { remote, local } = context;
    conflicts.add({
      policy,
      local: describe(local),
      remote: remote.type === "delete" ? "deleted it" : describe(remote.data),
      decision:
        typeof decision === "string" ? `the ${decision} version` : describe(decision.data as never),
    });
    return decision;
  },
});

client.startSync();
