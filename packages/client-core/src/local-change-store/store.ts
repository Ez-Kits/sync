import type { DBExecutor, DBStorage } from "../db-storage";
import { loadCore, WasmStore } from "../wasm";
import type { AtomicLocalChangeStore, LocalChangeScope, StoredChangeBusEvent } from "./types";

/** SQL the core runs: statement and parameters in, rows (arrays of cells) out, as JSON. */
interface CoreSql {
  query(sql: string, paramsJson: string): Promise<string>;
}

const bigintAsNumber = (_key: string, cell: unknown) =>
  typeof cell === "bigint" ? Number(cell) : cell;

/**
 * JSON text of `value`. PGlite reads 64-bit integers as bigint, which JSON cannot hold: they
 * become numbers. A replacer slows every call down, so it only runs when a bigint is there.
 */
export const json = (value: unknown) => {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify(value, bigintAsNumber);
  }
};

/** Statements of the core that return no rows: run, without reading results. */
const writes = /^(INSERT|DELETE|UPDATE|CREATE|DROP|ALTER)\b(?![\s\S]*\bRETURNING\b)/;

function coreSql(executor: DBExecutor): CoreSql {
  return {
    async query(sql, paramsJson) {
      const params = JSON.parse(paramsJson) as unknown[];
      if (writes.test(sql)) {
        await executor.exec({ sql, params, method: "run" });
        return "[]";
      }
      const { rows } = await executor.exec({ sql, params, method: "all", rowMode: "array" });
      return json(rows);
    },
  };
}

/** `Store.appendPlan`: each statement and the rows it binds, or the prune's cutoff. */
type AppendPlan = ([string, "events" | "applied", number, number] | [string, "prune", number])[];

function bindAppend(
  events: readonly StoredChangeBusEvent[],
  rows: AppendPlan[number][1],
  from: number,
  to: number | undefined,
): unknown[] {
  if (rows === "prune") return [from];
  return events
    .slice(from, to)
    .flatMap((event) =>
      rows === "events"
        ? [
            event.id,
            event.type,
            event.collection,
            json(event.data ?? null),
            event.recordId,
            event.createdAt,
          ]
        : [event.id, event.createdAt],
    );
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
      // The core writes the statements and this binds them: values skip a trip through it.
      const newest = Math.max(...events.map((event) => event.createdAt));
      const plan = JSON.parse((await ready()).appendPlan(events.length, newest)) as AppendPlan;
      const executor = transactionContext ?? dbStorage;
      for (const [sql, rows, from, to] of plan) {
        await executor.exec({ sql, params: bindAppend(events, rows, from, to), method: "run" });
      }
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
