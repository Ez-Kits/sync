import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineTypeOrmCollection } from "@ez-kits/sync-client-typeorm-adapter";
import { createTypeOrmSqliteDBAdapter } from "@ez-kits/sync-client-typeorm-adapter/sqlite";
import { Todo } from "./db/entities.ts";
import { dbStorage } from "./db/storage.ts";

/** A collection: a name, the entity behind it and its primary key. */
export const todosCollection = defineTypeOrmCollection({
  name: "todos",
  entity: Todo,
  primaryField: "id",
});

/**
 * A TypeORM data source running on the storage, opened by the client. Read with
 * `dbAdapter.db.repositories.todos`; write through the client.
 */
const dbAdapter = createTypeOrmSqliteDBAdapter({ dbStorage, collections: [todosCollection] });

/** No sync adapter: the app works fully offline. See the other examples to add a backend. */
export const client = createSyncClient({ collections: [todosCollection], dbAdapter });
