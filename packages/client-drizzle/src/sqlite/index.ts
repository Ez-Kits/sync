import type { CollectionConfigMap, DBExecutor } from "@ez-kits/sync-client-core";
import type { AnyRelations } from "drizzle-orm";
// Deep import: the driver entry point would pull in sql.js.
import { sqlJsCodecs } from "drizzle-orm/sql-js/codecs";
import type { DrizzleSQLiteConfig } from "drizzle-orm/sqlite-core";
import {
  drizzle,
  type SqliteProxyExecutors,
  type SqliteRemoteDatabase,
} from "drizzle-orm/sqlite-proxy";
import type { BuildRelationsFromCollections, BuildSchemaFromCollections } from "../collection";
import {
  createDrizzleProxyDBAdapter,
  type DrizzleProxyDBAdapterConfig,
} from "../create-drizzle-proxy-db-adapter";
import type { DrizzleDBAdapter } from "../types";

/** Drizzle options of SQLite adapters. `codecs` default to Drizzle's sql.js codecs. */
export type DrizzleSqliteOptions<TRelations extends AnyRelations> = Omit<
  DrizzleSQLiteConfig<TRelations>,
  "relations"
>;

export type DrizzleSqliteDBAdapterConfig<
  C extends CollectionConfigMap,
  TRelations extends AnyRelations = BuildRelationsFromCollections<C>,
> = DrizzleProxyDBAdapterConfig<C, TRelations, DrizzleSqliteOptions<TRelations>>;

/** `drizzle-orm/sqlite-proxy` executors that run every statement on a DB storage. */
export function sqliteProxyExecutors(executor: DBExecutor): SqliteProxyExecutors {
  return {
    all: (async (sql: string, params: unknown[], rowMode?: "array" | "object") =>
      (await executor.exec({ sql, params, method: "all", rowMode }))
        .rows) as SqliteProxyExecutors["all"],
    get: (async (sql: string, params: unknown[], rowMode?: "array" | "object") =>
      (await executor.exec({ sql, params, method: "get", rowMode }))
        .rows[0]) as SqliteProxyExecutors["get"],
    run: async (sql: string, params: unknown[]) => {
      await executor.exec({ sql, params, method: "run" });
    },
  };
}

/**
 * A Drizzle adapter for SQLite storages (sql.js, SQLite WASM), through
 * `drizzle-orm/sqlite-proxy`.
 */
export function createDrizzleSqliteDBAdapter<
  C extends CollectionConfigMap,
  TRelations extends AnyRelations = BuildRelationsFromCollections<C>,
>(
  config: DrizzleSqliteDBAdapterConfig<C, TRelations>,
): DrizzleDBAdapter<C, SqliteRemoteDatabase<unknown, TRelations>, BuildSchemaFromCollections<C>> {
  const drizzleOptions = config.drizzleOptions ?? {};
  return createDrizzleProxyDBAdapter(config, {
    dialect: "sqlite",
    createDatabase: (executor, relations: TRelations) =>
      drizzle(sqliteProxyExecutors(executor), {
        ...drizzleOptions,
        relations,
        codecs: drizzleOptions.codecs ?? sqlJsCodecs,
      }),
  });
}
