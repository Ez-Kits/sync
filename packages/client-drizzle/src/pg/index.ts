import type { CollectionConfigMap } from "@ez-kits/sync-client-core";
import type { AnyRelations } from "drizzle-orm";
import type { DrizzlePgConfig } from "drizzle-orm/pg-core";
import { drizzle, type PgRemoteDatabase } from "drizzle-orm/pg-proxy";
// Deep import: the driver entry point would pull in PGlite.
import { pgliteCodecs } from "drizzle-orm/pglite/codecs";
import type { BuildRelationsFromCollections, BuildSchemaFromCollections } from "../collection";
import {
  createDrizzleProxyDBAdapter,
  type DrizzleProxyDBAdapterConfig,
} from "../create-drizzle-proxy-db-adapter";
import type { DrizzleDBAdapter } from "../types";

/** Drizzle options of Postgres adapters. `codecs` default to Drizzle's PGlite codecs. */
export type DrizzlePgOptions<TRelations extends AnyRelations> = Omit<
  DrizzlePgConfig<TRelations>,
  "relations"
>;

export type DrizzlePgDBAdapterConfig<
  C extends CollectionConfigMap,
  TRelations extends AnyRelations = BuildRelationsFromCollections<C>,
> = DrizzleProxyDBAdapterConfig<C, TRelations, DrizzlePgOptions<TRelations>>;

/**
 * A Drizzle adapter for Postgres storages (PGlite), through `drizzle-orm/pg-proxy`.
 */
export function createDrizzlePgDBAdapter<
  C extends CollectionConfigMap,
  TRelations extends AnyRelations = BuildRelationsFromCollections<C>,
>(
  config: DrizzlePgDBAdapterConfig<C, TRelations>,
): DrizzleDBAdapter<C, PgRemoteDatabase<TRelations>, BuildSchemaFromCollections<C>> {
  const drizzleOptions = config.drizzleOptions ?? {};
  return createDrizzleProxyDBAdapter(config, {
    dialect: "postgres",
    createDatabase: (executor, relations: TRelations) =>
      drizzle(
        async (sql, params, method) =>
          executor.exec({
            sql,
            params,
            method: "all",
            rowMode: method === "all" ? "array" : "object",
          }),
        { ...drizzleOptions, relations, codecs: drizzleOptions.codecs ?? pgliteCodecs },
      ),
  });
}
