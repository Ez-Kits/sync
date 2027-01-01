// Imported by path: as a dependency, a release of the web client would also release this package,
// without the native libraries that it needs in the same version.
import { localWins, mergeFields } from "../../../client-conflict-resolution/dist/index.mjs";
import type {
  CollectionConfig,
  PushConflictError as CoreConflict,
  SyncAdapterFor,
} from "../../../client-core/dist/index.mjs";
import { expectTypeOf, test } from "vite-plus/test";
import {
  createScopedSyncClientReactNative,
  createSyncClient,
  createSyncClientReactNative,
  type LiveResult,
  type SyncAdapter,
  type SyncClient,
  syncCollection,
} from "../../src";

interface Todo {
  id: string;
  title: string;
}
const todos = syncCollection<Todo>("todos");
const {
  syncClient: client,
  useLiveQuery,
  useRow,
  useRows,
} = createSyncClientReactNative({ database: null, collections: [todos] });

test("rows have the collection's type", () => {
  expectTypeOf(useRows(todos)).toEqualTypeOf<LiveResult<Todo[]>>();
  expectTypeOf(useRow(todos, "a").data).toEqualTypeOf<Todo | undefined>();
  const count = useLiveQuery({ query: async (one) => (await one.collection(todos).all()).length });
  expectTypeOf(count).toEqualTypeOf<LiveResult<number>>();
  expectTypeOf(client.collection(todos).get("a")).resolves.toEqualTypeOf<Todo | undefined>();
  // @ts-expect-error a row needs all of its fields
  void client.collection(todos).insert({ id: "a" });
  void client.collection(todos).update({ id: "a", title: "one" });
  // @ts-expect-error not a field of the row
  syncCollection<Todo>("todos", { key: "code" });
});

test("only the scoped form has a provider, and only the other has a client", () => {
  const scoped = createScopedSyncClientReactNative({
    createConfig: (scope) => ({ database: `${scope}.db`, collections: [todos] }),
  });
  expectTypeOf(scoped).not.toHaveProperty("syncClient");
  expectTypeOf(scoped.useSyncClient).returns.toEqualTypeOf<SyncClient>();
  expectTypeOf(createSyncClientReactNative).returns.not.toHaveProperty("SyncClientProvider");
});

test("adapters and conflict policies of the web client fit", () => {
  type Todos = CollectionConfig<"todos", unknown, Partial<Todo>, Todo, Todo, "id", string>;
  type WebAdapter = SyncAdapterFor<readonly [Todos], string>;
  expectTypeOf<WebAdapter>().toExtend<SyncAdapter>();
  expectTypeOf<CoreConflict["events"]>().toExtend<{ rev?: number }[]>();
  createSyncClient({ database: null, collections: [todos], resolveConflict: localWins() });
  const resolveConflict = mergeFields({
    fields: {},
    onMissingLocal: "remote",
    onRemoteDelete: "remote",
  });
  createSyncClient({ database: null, collections: [todos], resolveConflict });
});
