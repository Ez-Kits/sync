import type { BaseDBAdapter, CollectionConfig, SyncClient } from "@ez-kits/sync-client-core";
import { expectTypeOf, test } from "vite-plus/test";
import { createScopedSyncClientVue, createSyncClientVue, type UseLiveQueryResult } from "../../src";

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
const vue = createSyncClientVue({ collections, dbAdapter });

test("createSyncClientVue keeps the client fully typed", () => {
  expectTypeOf(vue).not.toBeAny();
  expectTypeOf(vue.useLiveQuery).not.toBeAny();
  // Without a typed serializer the checkpoint type comes from the collections.
  expectTypeOf(vue.syncClient).toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf(vue.useSyncClient).returns.toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf(vue).not.toHaveProperty("SyncClientProvider");
});

test("useLiveQuery infers the query result and adapter types", () => {
  const result = vue.useLiveQuery({
    collections: ["todos"],
    query: async (qb, schema) => {
      expectTypeOf(qb).toEqualTypeOf<QueryBuilder>();
      expectTypeOf(schema.todos).toEqualTypeOf<"todos-table">();
      return [] as Todo[];
    },
  });
  expectTypeOf(result).toEqualTypeOf<UseLiveQueryResult<Todo[]>>();
  expectTypeOf(result.data.value).toEqualTypeOf<Todo[] | undefined>();
  expectTypeOf(result.error.value).toEqualTypeOf<Error | undefined>();
  expectTypeOf(result.isPending.value).toEqualTypeOf<boolean>();

  vue.useLiveQuery({
    query: () => 1,
    isEqual: (previous, next) => {
      expectTypeOf(previous).toEqualTypeOf<number>();
      expectTypeOf(next).toEqualTypeOf<number>();
      return previous === next;
    },
  });

  vue.useLiveQuery({ collections: () => ["todos", "tags"], query: () => 1 });
  vue.usePullState(() => ["todos"]);
  // @ts-expect-error only known collections have a pull state
  vue.usePullState(() => ["projects"]);
  vue.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: () => ["projects"],
    query: () => 1,
  });

  vue.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: ["projects"],
    query: () => 1,
  });
});

test("options are validated like createSyncClient", () => {
  createSyncClientVue({
    collections,
    // @ts-expect-error the adapter must implement the DB adapter contract
    dbAdapter: { queryBuilder: dbAdapter.queryBuilder },
  });
  createSyncClientVue({
    collections,
    dbAdapter,
    // @ts-expect-error checkpoints always live in the adapter's local-change store
    checkpointStorage: { getCheckpoint: async () => undefined, saveCheckpoint: async () => {} },
  });
  const serialized = createSyncClientVue({
    collections,
    dbAdapter,
    checkpointSerializer: {
      serialize: (checkpoint: Checkpoint) => checkpoint.cursor,
      deserialize: (value: string): Checkpoint => ({ cursor: value }),
    },
  });
  expectTypeOf(serialized.syncClient).toEqualTypeOf<SyncClient<Collections, DB, Checkpoint>>();
});

test("createScopedSyncClientVue infers the client from createConfig", () => {
  const scoped = createScopedSyncClientVue({
    createConfig: (scope) => {
      expectTypeOf(scope).toEqualTypeOf<string>();
      return { collections, dbAdapter };
    },
  });
  expectTypeOf(scoped).not.toHaveProperty("syncClient");
  expectTypeOf(scoped.useSyncClient).returns.toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf<InstanceType<typeof scoped.SyncClientProvider>["$props"]>().toEqualTypeOf<{
    scope: string;
  }>();
  scoped.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: ["projects"],
    query: () => 1,
  });

  const serialized = createScopedSyncClientVue({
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
