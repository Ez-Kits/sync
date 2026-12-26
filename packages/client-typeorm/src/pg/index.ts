import type { CollectionConfigMap } from "@ez-kits/sync-client-core";
import { DataSource, type DataSourceOptions } from "typeorm";
import type { BuildSchemaFromCollections } from "../collection";
import {
  createTypeOrmProxyDBAdapter,
  type TypeOrmProxyDBAdapterConfig,
} from "../core/create-typeorm-proxy-db-adapter";
import type { TypeOrmDBAdapter } from "../types";
import { createTypeOrmPgDriver } from "./storage-driver";

export * from "./storage-driver";

/** Data source options of Postgres adapters; the type, driver and entities are set for you. */
export type TypeOrmPgDataSourceOptions = Omit<
  Extract<DataSourceOptions, { type: "postgres" }>,
  "type" | "driver" | "entities"
>;

export type TypeOrmPgDBAdapterConfig<C extends CollectionConfigMap> = TypeOrmProxyDBAdapterConfig<
  C,
  TypeOrmPgDataSourceOptions
>;

/**
 * A TypeORM adapter for Postgres storages (PGlite). It creates a `postgres` data source
 * whose `pg` module runs every statement on the storage ({@link createTypeOrmPgDriver}).
 */
export function createTypeOrmPgDBAdapter<C extends CollectionConfigMap>(
  config: TypeOrmPgDBAdapterConfig<C>,
): TypeOrmDBAdapter<C, BuildSchemaFromCollections<C>> {
  return createTypeOrmProxyDBAdapter(config, {
    dialect: "postgres",
    createDataSource: (dbStorage, entities, dataSourceOptions) =>
      new DataSource({
        // Storage engines run their own extensions; PGlite cannot create TypeORM's.
        installExtensions: false,
        ...dataSourceOptions,
        type: "postgres",
        driver: createTypeOrmPgDriver(dbStorage),
        entities,
      }),
  });
}
