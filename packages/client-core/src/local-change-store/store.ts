import type { DBExecutor, DBStorage } from "../db-storage";
import { loadCore, WasmStore } from "../wasm";
import type { AtomicLocalChangeStore, LocalChangeScope } from "./types";

/** SQL the core runs: statement and parameters in, rows (arrays of cells) out, as JSON. */
interface CoreSql {
  query(sql: string, paramsJson: string): Promise<string>;
}

/** JSON text of `value`. PGlite reads 64-bit integers as bigint, which JSON cannot hold. */
export const json = (value: unknown) =>
  JSON.stringify(value, (_key, cell: unknown) => (typeof cell === "bigint" ? Number(cell) : cell));

function coreSql(executor: DBExecutor): CoreSql {
  return {
    async query(sql, paramsJson) {
      const { rows } = await executor.exec({
        sql,
        params: JSON.parse(paramsJson) as unknown[],
        method: "all",
        rowMode: "array",
      });
      return json(rows);
    },
  };
}

const scopeJson = (scope: LocalChangeScope | undefined) =>
  scope === undefined ? undefined : JSON.stringify(scope);

/**
 * The outbox and sync state in the `ez_sync_*` tables of `dbStorage`, read and written by the
 * Rust core. A call's `transactionContext` is the `sql` executor of an open adapter
 * transaction (`DBAdapterTransactionContext.sql`); without it, the call runs on the storage.
 */
export function createLocalChangeStore(
  dbStorage: DBStorage,
): AtomicLocalChangeStore<DBExecutor | undefined> &
  Required<Pick<AtomicLocalChangeStore<DBExecutor | undefined>, "getPendingEventKeys">> {
  let core: WasmStore | undefined;
  const ready = async () => {
    await loadCore();
    return (core ??= new WasmStore(dbStorage.dialect));
  };
  const sqlOf = (transactionContext: DBExecutor | undefined) =>
    coreSql(transactionContext ?? dbStorage);
  return {
    atomicLocalMutationCapability: "atomic",
    async initialize() {
      const store = await ready();
      // One transaction, so contexts initializing at once do not interleave.
      await dbStorage.transaction((tx) => store.initialize(coreSql(tx)));
    },
    async appendEvents(events, transactionContext) {
      if (events.length === 0) return;
      await (await ready()).appendEvents(sqlOf(transactionContext), json(events));
    },
    async hasAppliedEvent(eventId, transactionContext) {
      return (await ready()).hasAppliedEvent(sqlOf(transactionContext), eventId);
    },
    async getPendingEvents(scope, transactionContext) {
      return JSON.parse(
        await (await ready()).pendingEvents(sqlOf(transactionContext), scopeJson(scope)),
      );
    },
    async getPendingEventKeys(transactionContext) {
      return JSON.parse(await (await ready()).pendingKeys(sqlOf(transactionContext)));
    },
    async deleteEvents(ids, transactionContext) {
      await (await ready()).deleteEvents(sqlOf(transactionContext), ids);
    },
    async getCheckpoint(collection, transactionContext) {
      return (await ready()).checkpoint(sqlOf(transactionContext), collection);
    },
    async saveCheckpoint(collection, value, transactionContext) {
      await (await ready()).saveCheckpoint(sqlOf(transactionContext), collection, value);
    },
    async getSkippedRemoteEvents(scope, transactionContext) {
      return JSON.parse(
        await (await ready()).skippedEvents(sqlOf(transactionContext), scopeJson(scope)),
      );
    },
    async upsertSkippedRemoteEvent(entry, transactionContext) {
      await (await ready()).upsertSkippedEvent(sqlOf(transactionContext), json(entry));
    },
    async removeSkippedRemoteEvents(keys, transactionContext) {
      if (keys.length === 0) return;
      await (await ready()).removeSkippedEvents(sqlOf(transactionContext), json(keys));
    },
    async getRevision({ collection, recordId }, transactionContext) {
      return (await ready()).revision(sqlOf(transactionContext), collection, recordId);
    },
    async upsertRevision({ collection, recordId, rev }, transactionContext) {
      await (await ready()).upsertRevision(sqlOf(transactionContext), collection, recordId, rev);
    },
    async removeRevisions(collection, transactionContext) {
      await (await ready()).removeRevisions(sqlOf(transactionContext), collection);
    },
  };
}
