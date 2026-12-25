import { expectTypeOf, test } from "vite-plus/test";
import type * as PublicAPI from "../../src";
import { isLocalMutationCommitted, type LocalMutation } from "../../src/collection/local-mutation";
import {
  APPLIED_EVENT_RETENTION_MS,
  type RecordKey,
  type ILocalChangeStore,
  type LocalChangeScope,
  type StoredChangeBusEvent,
} from "../../src/local-change-store";
import { store } from "./fixtures";

test("the outbox store is internal: adapters no longer bring their own", () => {
  expectTypeOf<typeof PublicAPI>().not.toHaveProperty("APPLIED_EVENT_RETENTION_MS");
  expectTypeOf<typeof PublicAPI>().not.toHaveProperty("isLocalMutationCommitted");
  // @ts-expect-error not exported
  type _Store = PublicAPI.ILocalChangeStore;
  // @ts-expect-error not exported
  type _Atomic = PublicAPI.AtomicLocalChangeStore;
  // @ts-expect-error not exported
  type _Event = PublicAPI.StoredChangeBusEvent;
});

test("reads take a collection or one record, and a transaction context", () => {
  expectTypeOf<LocalChangeScope>().toEqualTypeOf<string | RecordKey>();
  expectTypeOf(store.getPendingEvents()).resolves.toEqualTypeOf<StoredChangeBusEvent[]>();
  expectTypeOf(store.getPendingEvents("todos")).resolves.toEqualTypeOf<StoredChangeBusEvent[]>();
  // @ts-expect-error a record scope names its collection
  void store.getPendingEvents({ recordId: "1" });

  type Typed = ILocalChangeStore<{ kind: "tx" }>;
  expectTypeOf<Typed["getPendingEvents"]>()
    .parameter(1)
    .toEqualTypeOf<{ kind: "tx" } | undefined>();
});

test("stores answer whether an event was applied, and retries ask them", () => {
  expectTypeOf(store.hasAppliedEvent("e1")).resolves.toEqualTypeOf<boolean>();
  expectTypeOf<ILocalChangeStore<{ kind: "tx" }>["hasAppliedEvent"]>()
    .parameter(1)
    .toEqualTypeOf<{ kind: "tx" } | undefined>();
  expectTypeOf(APPLIED_EVENT_RETENTION_MS).toEqualTypeOf<number>();
  expectTypeOf(isLocalMutationCommitted).parameters.toEqualTypeOf<
    [ILocalChangeStore, LocalMutation]
  >();
  expectTypeOf(isLocalMutationCommitted).returns.resolves.toEqualTypeOf<boolean>();
});

test("the database assigns event order: stored events carry no sequence", () => {
  expectTypeOf<StoredChangeBusEvent>().not.toHaveProperty("seq");
});
