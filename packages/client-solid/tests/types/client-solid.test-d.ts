import type { BaseDBAdapter, CollectionConfig, SyncClient } from "@ez-kits/sync-client-core";
import type { Component } from "solid-js";
import { expectTypeOf, test } from "vite-plus/test";
import {
  createScopedSyncClientSolid,
  createSyncClientSolid,
  type ScopedSyncClientProviderProps,
  type UseLiveQueryResult,
} from "../../src";

interface Todo {
  id: number;
  title: string;
}
interface Checkpoint {
  cursor: string;
}
type Collections = [
  CollectionConfig<"todos", unknown, Partial<Todo>, Omit<Todo, "id">, Todo, "id", Checkpoint>,
  CollectionConfig<"tags", unknown, { name: string }, { name: string }, { name: string }, "name">,
];
interface QueryBuilder {
  readonly kind: "query-builder";
}
type DB = BaseDBAdapter<Collections, QueryBuilder, { todos: "todos-table"; tags: "tags-table" }>;

declare const collections: Collections;
declare const dbAdapter: DB;
const solid = createSyncClientSolid({ collections, dbAdapter });

test("createSyncClientSolid keeps the client fully typed", () => {
  expectTypeOf(solid).not.toBeAny();
  expectTypeOf(solid.useLiveQuery).not.toBeAny();
  // Without a typed serializer the checkpoint type comes from the collections.
  expectTypeOf(solid.syncClient).toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf(solid.useSyncClient).returns.toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf(solid).not.toHaveProperty("SyncClientProvider");
});

test("useLiveQuery infers the query result and adapter types", () => {
  const result = solid.useLiveQuery({
    collections: ["todos"],
    query: async (qb, schema) => {
      expectTypeOf(qb).toEqualTypeOf<QueryBuilder>();
      expectTypeOf(schema.todos).toEqualTypeOf<"todos-table">();
      return [] as Todo[];
    },
  });
  expectTypeOf(result).toEqualTypeOf<UseLiveQueryResult<Todo[]>>();
  expectTypeOf(result.data).toEqualTypeOf<Todo[] | undefined>();
  expectTypeOf(result.error).toEqualTypeOf<Error | undefined>();
  expectTypeOf(result.isPending).toEqualTypeOf<boolean>();

  solid.useLiveQuery({
    query: () => 1,
    isEqual: (previous, next) => {
      expectTypeOf(previous).toEqualTypeOf<number>();
      expectTypeOf(next).toEqualTypeOf<number>();
      return previous === next;
    },
  });

  solid.useLiveQuery({ collections: () => ["todos", "tags"], query: () => 1 });
  solid.usePullState(() => ["todos"]);
  // @ts-expect-error only known collections have a pull state
  solid.usePullState(() => ["projects"]);
  solid.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: () => ["projects"],
    query: () => 1,
  });

  solid.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: ["projects"],
    query: () => 1,
  });
});

test("options are validated like createSyncClient", () => {
  createSyncClientSolid({
    collections,
    // @ts-expect-error the adapter must implement the DB adapter contract
    dbAdapter: { queryBuilder: dbAdapter.queryBuilder },
  });
  createSyncClientSolid({
    collections,
    dbAdapter,
    // @ts-expect-error checkpoints always live in the adapter's local-change store
    checkpointStorage: { getCheckpoint: async () => undefined, saveCheckpoint: async () => {} },
  });
  const serialized = createSyncClientSolid({
    collections,
    dbAdapter,
    checkpointSerializer: {
      serialize: (checkpoint: Checkpoint) => checkpoint.cursor,
      deserialize: (value: string): Checkpoint => ({ cursor: value }),
    },
  });
  expectTypeOf(serialized.syncClient).toEqualTypeOf<SyncClient<Collections, DB, Checkpoint>>();
});

test("createScopedSyncClientSolid infers the client from createConfig", () => {
  const scoped = createScopedSyncClientSolid({
    createConfig: (scope) => {
      expectTypeOf(scope).toEqualTypeOf<string>();
      return { collections, dbAdapter };
    },
  });
  expectTypeOf(scoped).not.toHaveProperty("syncClient");
  expectTypeOf(scoped.useSyncClient).returns.toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf(scoped.SyncClientProvider).toEqualTypeOf<Component<ScopedSyncClientProviderProps>>();
  scoped.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: ["projects"],
    query: () => 1,
  });

  const serialized = createScopedSyncClientSolid({
    createConfig: () => ({
      collections,
      dbAdapter,
      checkpointSerializer: {
        serialize: (checkpoint: Checkpoint) => checkpoint.cursor,
        deserialize: (value: string): Checkpoint => ({ cursor: value }),
      },
    }),
  });
  expectTypeOf(serialized.useSyncClient).returns.toEqualTypeOf<
    SyncClient<Collections, DB, Checkpoint>
  >();
});
