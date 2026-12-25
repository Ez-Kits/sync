import type { CollectionConfigMap } from "@ez-kits/sync-client-core";
import { DataSource, type DataSourceOptions } from "typeorm";
import type { BuildSchemaFromCollections } from "../collection";
import {
  createTypeOrmProxyDBAdapter,
  type TypeOrmProxyDBAdapterConfig,
} from "../core/create-typeorm-proxy-db-adapter";
import type { TypeOrmDBAdapter } from "../types";
import { createTypeOrmSqliteDriver } from "./storage-driver";

export * from "./storage-driver";

/** Data source options of SQLite adapters; the type, driver and entities are set for you. */
export type TypeOrmSqliteDataSourceOptions = Omit<
  Extract<DataSourceOptions, { type: "expo" }>,
  "type" | "database" | "driver" | "entities"
>;

export type TypeOrmSqliteDBAdapterConfig<C extends CollectionConfigMap> =
  TypeOrmProxyDBAdapterConfig<C, TypeOrmSqliteDataSourceOptions>;

/**
 * A TypeORM adapter for SQLite storages (sql.js, SQLite WASM). It creates an `expo` data
 * source whose driver runs every statement on the storage
 * ({@link createTypeOrmSqliteDriver}).
 */
export function createTypeOrmSqliteDBAdapter<C extends CollectionConfigMap>(
  config: TypeOrmSqliteDBAdapterConfig<C>,
): TypeOrmDBAdapter<C, BuildSchemaFromCollections<C>> {
  return createTypeOrmProxyDBAdapter(config, {
    dialect: "sqlite",
    createDataSource: (dbStorage, entities, dataSourceOptions) =>
      new DataSource({
        ...dataSourceOptions,
        type: "expo",
        database: dbStorage.key,
        driver: createTypeOrmSqliteDriver(dbStorage),
        entities,
      }),
  });
}
