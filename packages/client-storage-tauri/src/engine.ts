import type { DBEngine, DBQuery, DBQueryResult } from "@ez-kits/sync-client-core";
import { invoke } from "@tauri-apps/api/core";
import { decodeValue, encodeValue } from "./values";

export interface TauriEngineOptions {
  /**
   * The database's file name, in the app's data folder. Not a path: the plugin refuses names
   * that point elsewhere.
   */
  filename: string;
}

/**
 * Open a database through `tauri-plugin-ezsync`. Opening one that is open already closes it
 * for whoever had it, and rolls back their transaction.
 */
export async function openTauriEngine({ filename }: TauriEngineOptions): Promise<DBEngine> {
  const session = await call<number>("open", { filename });
  return {
    async exec(query: DBQuery): Promise<DBQueryResult> {
      const params = query.params.map(encodeValue);
      const result = await call<{ rows: object[]; affectedRows?: number }>("exec", {
        session,
        query: { ...query, params },
      });
      return { ...result, rows: result.rows.map(decodeRow) };
    },
    close: () => call("close", { session }),
  };
}

/** Delete a database and its journal files. Does nothing when there is none. */
export function destroyTauriDatabase({ filename }: TauriEngineOptions): Promise<void> {
  return call("destroy", { filename });
}

/** The plugin rejects with a string; the client expects errors. */
async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(`plugin:ezsync|${command}`, args);
  } catch (error) {
    throw new Error(String(error));
  }
}

function decodeRow(row: object): unknown {
  if (Array.isArray(row)) return row.map(decodeValue);
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name, decodeValue(value)]));
}
