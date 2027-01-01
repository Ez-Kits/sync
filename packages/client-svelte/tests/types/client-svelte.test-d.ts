import type { BaseDBAdapter, CollectionConfig, SyncClient } from "@ez-kits/sync-client-core";
import type { Component } from "svelte";
import { expectTypeOf, test } from "vite-plus/test";
import {
  createScopedSyncClientSvelte,
  createSyncClientSvelte,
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
const svelte = createSyncClientSvelte({ collections, dbAdapter });

test("createSyncClientSvelte keeps the client fully typed", () => {
  expectTypeOf(svelte).not.toBeAny();
  expectTypeOf(svelte.useLiveQuery).not.toBeAny();
  // Without a typed serializer the checkpoint type comes from the collections.
  expectTypeOf(svelte.syncClient).toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf(svelte.useSyncClient).returns.toEqualTypeOf<SyncClient<Collections, DB>>();
  expectTypeOf(svelte).not.toHaveProperty("SyncClientProvider");
});

test("useLiveQuery infers the query result and adapter types", () => {
  const result = svelte.useLiveQuery({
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

  svelte.useLiveQuery({
    query: () => 1,
    isEqual: (previous, next) => {
      expectTypeOf(previous).toEqualTypeOf<number>();
      expectTypeOf(next).toEqualTypeOf<number>();
      return previous === next;
    },
  });

  svelte.useLiveQuery({ collections: () => ["todos", "tags"], query: () => 1 });
  svelte.usePullState(() => ["todos"]);
  // @ts-expect-error only known collections have a pull state
  svelte.usePullState(() => ["projects"]);
  svelte.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: () => ["projects"],
    query: () => 1,
  });

  svelte.useLiveQuery({
    // @ts-expect-error live queries only watch known collections
    collections: ["projects"],
    query: () => 1,
  });
});

test("options are validated like createSyncClient", () => {
  createSyncClientSvelte({
    collections,
    // @ts-expect-error the adapter must implement the DB adapter contract
    dbAdapter: { queryBuilder: dbAdapter.queryBuilder },
  });
  createSyncClientSvelte({
    collections,
    dbAdapter,
    // @ts-expect-error checkpoints always live in the adapter's local-change store
    checkpointStorage: { getCheckpoint: async () => undefined, saveCheckpoint: async () => {} },
  });
  const serialized = createSyncClientSvelte({
    collections,
    dbAdapter,
    checkpointSerializer: {
      serialize: (checkpoint: Checkpoint) => checkpoint.cursor,
      deserialize: (value: string): Checkpoint => ({ cursor: value }),
    },
  });
  expectTypeOf(serialized.syncClient).toEqualTypeOf<SyncClient<Collections, DB, Checkpoint>>();
});

test("createScopedSyncClientSvelte infers the client from createConfig", () => {
  const scoped = createScopedSyncClientSvelte({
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

  const serialized = createScopedSyncClientSvelte({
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
