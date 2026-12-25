import "reflect-metadata";
import { expect, test, vi } from "vite-plus/test";
import { PrimaryColumn } from "typeorm";
import { buildSchemaFromCollections, defineTypeOrmCollection } from "../src/collection";
import { createTypeOrmProxyDBAdapter } from "../src/core/create-typeorm-proxy-db-adapter";

class Todo {
  id!: number;
  title!: string;
}

class ExtraEntity {
  id!: string;
}

PrimaryColumn("integer")(Todo.prototype, "id");
const collection = defineTypeOrmCollection({ name: "todos", entity: Todo, primaryField: "id" });

/** An adapter whose driver hands back the mock data source. */
function adapterFor(
  db: unknown,
  createDataSource = vi.fn(() => db as never),
  collections: readonly unknown[] = [collection],
) {
  return createTypeOrmProxyDBAdapter(
    { dbStorage: { dialect: "sqlite" } as never, collections: collections as [typeof collection] },
    { dialect: "sqlite", createDataSource },
  );
}

function makeDb(row: unknown = { id: 1, title: "one" }) {
  const calls: unknown[][] = [];
  const execute = vi.fn(async () => ({}));
  const write: unknown[] = [];
  const builder = {
    insert: () => builder,
    into: () => builder,
    values: (values: unknown) => (write.push("insert", values), builder),
    update: () => builder,
    set: (values: unknown) => (write.push("update", values), builder),
    where: (where: unknown) => (write.push(where), builder),
    updateEntity: () => builder,
    execute: async () => {
      calls.push(write.splice(0));
      return execute();
    },
  };
  const repository = {
    createQueryBuilder: () => builder,
    delete: vi.fn(async (where: unknown) => {
      calls.push(["delete", where]);
    }),
    findOneOrFail: vi.fn(async (options: unknown) => {
      calls.push(["get", options]);
      if (row == null) throw new Error("missing");
      return row;
    }),
    findOne: vi.fn(async (options: unknown) => {
      calls.push(["optional", options]);
      return row ?? null;
    }),
    find: vi.fn(async () => [row]),
  };
  const db = {
    options: { type: "sqljs" },
    initialize: vi.fn(async () => db),
    destroy: vi.fn(async () => {}),
    getRepository: vi.fn(() => repository),
    transaction: vi.fn(async (fn: (manager: any) => Promise<unknown>) => fn(db)),
  };
  return { db, repository, execute, calls };
}

test("TypeORM collection validates metadata primary key and builds entity schema", () => {
  expect(collection.primaryField).toBe("id");
  expect(buildSchemaFromCollections([collection])).toEqual({ todos: Todo });
  expect(() =>
    defineTypeOrmCollection({ name: "bad", entity: Todo, primaryField: "title" } as never),
  ).toThrow("Primary field mismatch");
  class NoPrimary {
    value!: string;
  }
  expect(() =>
    defineTypeOrmCollection({ name: "none", entity: NoPrimary, primaryField: "value" } as never),
  ).toThrow("Primary field not found");
});

class Item {
  listId!: string;
  position!: number;
  label!: string;
}
PrimaryColumn("text")(Item.prototype, "listId");
PrimaryColumn("integer")(Item.prototype, "position");
const itemsCollection = defineTypeOrmCollection({
  name: "items",
  entity: Item,
  primaryField: ["position", "listId"],
});

test("TypeORM collection checks a composite key against the entity's primary columns", () => {
  expect(itemsCollection.primaryField).toEqual(["position", "listId"]);
  for (const primaryField of [["listId"], ["listId", "label"], ["listId", "listId"]]) {
    expect(() =>
      defineTypeOrmCollection({ name: "items", entity: Item, primaryField } as never),
    ).toThrow(`Primary field mismatch: metadata has ["listId","position"], expected`);
  }
  expect(() =>
    defineTypeOrmCollection({ name: "items", entity: Item, primaryField: "listId" }),
  ).toThrow('Primary field mismatch: metadata has ["listId","position"], expected "listId"');
});

test("TypeORM adapter matches composite keys on every key column", async () => {
  const row = { listId: "l1", position: 1, label: "a" };
  const { db, calls } = makeDb(row);
  const adapter = adapterFor(db, undefined, [itemsCollection]);
  const key = { listId: "l1", position: 1 };
  const where = { position: 1, listId: "l1" };
  await adapter.update("items" as never, { ...key, label: "b" } as never);
  await adapter.delete("items" as never, key as never);
  expect(await adapter.get("items" as never, key as never)).toEqual(row);
  expect(await adapter.getOptional!("items" as never, key as never)).toEqual(row);
  expect(calls).toEqual([
    ["update", { ...key, label: "b" }, where],
    ["delete", where],
    ["get", { where }],
    ["optional", { where }],
  ]);
  await expect(
    adapter.update("items" as never, { listId: "l1", label: "c" } as never),
  ).rejects.toThrow('Update requires primary field "position"');
  await expect(adapter.get("items" as never, "l1" as never)).rejects.toThrow(
    'Collection "items" has a composite primary key ["position","listId"]',
  );
});

test("TypeORM adapter runs CRUD, returns rows, handles optional absence, and runs transactions", async () => {
  const { db, calls } = makeDb();
  const adapter = adapterFor(db);
  expect(adapter.schema.todos).toBe(Todo);
  expect(adapter.queryBuilder).toBe(db);
  expect(adapter.querySchema.todos).toBe(Todo);
  await adapter.insert("todos" as never, { id: 1, title: "one" } as never);
  await adapter.update("todos" as never, { id: 1, title: "two" } as never);
  await adapter.delete("todos" as never, 1 as never);
  await expect(adapter.delete("todos" as never, { id: 1 } as never)).rejects.toThrow(
    'has a single primary field "id": pass its value, not an object',
  );
  expect(await adapter.get("todos" as never, 1 as never)).toEqual({ id: 1, title: "one" });
  expect(await adapter.getOptional!("todos" as never, 1 as never)).toEqual({ id: 1, title: "one" });
  expect(await adapter.getMany("todos" as never)).toHaveLength(1);
  await adapter.transaction(async (tx) => tx.insert("todos" as never, { id: 2 } as never));
  await expect(adapter.update("todos" as never, { title: "no id" } as never)).rejects.toThrow(
    'Update requires primary field "id"',
  );
  expect(calls).toContainEqual(["insert", { id: 1, title: "one" }]);
  expect(calls).toContainEqual(["update", { id: 1, title: "two" }, { id: 1 }]);
  expect(calls).toContainEqual(["insert", { id: 2 }]);
  expect(calls).toContainEqual(["delete", { id: 1 }]);
  expect(db.transaction).toHaveBeenCalledOnce();
});

test("TypeORM adapter runs transactions on a data source of their own, retrying a failed open", async () => {
  const main = makeDb();
  const own = makeDb();
  const adapter = adapterFor(
    main.db,
    vi
      .fn((): never => main.db as never)
      .mockReturnValueOnce(main.db as never)
      .mockReturnValueOnce(own.db as never),
  );
  own.db.initialize.mockRejectedValueOnce(new Error("cannot open"));
  const insert = () => adapter.transaction((tx) => tx.insert("todos" as never, { id: 2 } as never));
  await expect(insert()).rejects.toThrow("cannot open");
  await insert();
  await insert();
  expect(own.db.initialize).toHaveBeenCalledTimes(2);
  expect(own.db.transaction).toHaveBeenCalledTimes(2);
  expect(main.db.transaction).not.toHaveBeenCalled();
  expect(main.db.initialize).not.toHaveBeenCalled();
});

test("closing the adapter waits for its transaction and destroys an opened data source", async () => {
  const main = makeDb();
  const own = makeDb();
  const destroyMain = main.db.destroy;
  const adapter = adapterFor(
    main.db,
    vi
      .fn((): never => main.db as never)
      .mockReturnValueOnce(main.db as never)
      .mockReturnValueOnce(own.db as never),
  );

  // Never opened: nothing to destroy.
  await adapter.close!();
  expect(destroyMain).not.toHaveBeenCalled();

  Object.assign(main.db, { isInitialized: true });
  let finish!: () => void;
  const running = adapter.transaction(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await vi.waitFor(() => expect(finish).toBeDefined());
  const closing = adapter.close!();
  await Promise.resolve();
  expect(destroyMain).not.toHaveBeenCalled();
  finish();
  await running;
  await closing;
  expect(destroyMain).toHaveBeenCalledOnce();
  expect(own.db.destroy).toHaveBeenCalledOnce();
});

test("destroying the data source also closes the transaction data source, if it opened", async () => {
  const main = makeDb();
  const own = makeDb();
  const destroyMain = main.db.destroy;
  const adapter = adapterFor(
    main.db,
    vi
      .fn((): never => main.db as never)
      .mockReturnValueOnce(main.db as never)
      .mockReturnValueOnce(own.db as never),
  );
  const insert = () => adapter.transaction((tx) => tx.insert("todos" as never, { id: 2 } as never));

  // Never opened.
  await adapter.db.destroy();
  expect(destroyMain).toHaveBeenCalledTimes(1);
  expect(own.db.destroy).not.toHaveBeenCalled();

  // Opened, then reopened by the next transaction.
  await insert();
  await adapter.db.destroy();
  expect(own.db.destroy).toHaveBeenCalledTimes(1);
  await insert();
  expect(own.db.initialize).toHaveBeenCalledTimes(2);

  // Destroyed while opening fails: there is nothing to close.
  await adapter.db.destroy();
  let failOpen!: (error: Error) => void;
  own.db.initialize.mockImplementationOnce(
    () => new Promise((_, reject) => (failOpen = reject)) as never,
  );
  const failed = insert();
  await new Promise((resolve) => setTimeout(resolve));
  const destroyed = adapter.db.destroy();
  failOpen(new Error("cannot open"));
  await destroyed;
  await expect(failed).rejects.toThrow("cannot open");
  expect(own.db.destroy).toHaveBeenCalledTimes(2);
  expect(destroyMain).toHaveBeenCalledTimes(4);
});

test("TypeORM commitLocalMutation uses transaction-scoped repository operations", async () => {
  const { db, calls } = makeDb();
  const adapter = adapterFor(db);
  const callbackOrder: string[] = [];
  let transactionContext: any;

  await adapter.commitLocalMutation!({
    mutate: async (context) => {
      transactionContext = context;
      callbackOrder.push("mutate");
      const { operations } = context;
      await operations.insert("todos" as never, { id: 9, title: "transactional" } as never);
    },
    persistOutboxEvent: async (context) => {
      expect(context).toBe(transactionContext);
      callbackOrder.push("outbox");
    },
  });

  expect(db.transaction).toHaveBeenCalledOnce();
  expect(transactionContext.native).toBe(db);
  // The core's statements need the storage transaction under the manager, which a data
  // source of another driver does not have.
  await expect(
    transactionContext.sql.exec({ sql: "SELECT 1", params: [], method: "all" }),
  ).rejects.toThrow("The transaction does not run on a storage session.");
  expect(callbackOrder).toEqual(["mutate", "outbox"]);
  expect(calls).toContainEqual(["insert", { id: 9, title: "transactional" }]);
});

test("TypeORM adapter propagates repository failures and maps null optional reads", async () => {
  const { db, execute } = makeDb(null);
  const adapter = adapterFor(db);
  await expect(adapter.getOptional!("todos" as never, 1 as never)).resolves.toBeUndefined();
  await expect(adapter.get("todos" as never, 1 as never)).rejects.toThrow("missing");
  execute.mockRejectedValueOnce(new Error("write failed"));
  await expect(adapter.insert("todos" as never, { id: 2 } as never)).rejects.toThrow(
    "write failed",
  );
  await expect(adapter.delete("unknown" as never, 1 as never)).rejects.toThrow(
    "Unknown collection: unknown",
  );
});

test("the driver builds the data source from every entity and exposes typed repositories", () => {
  const { db, repository } = makeDb();
  const createDataSource = vi.fn(() => db as never);
  const adapter = adapterFor(db, createDataSource);
  expect(createDataSource).toHaveBeenCalledWith({ dialect: "sqlite" }, [Todo], undefined);
  expect((adapter.db.repositories as any).todos).toBe(repository);
  expect(Object.keys(adapter.db.repositories)).toEqual(["todos"]);

  createDataSource.mockReturnValue(makeDb().db as never);
  createTypeOrmProxyDBAdapter(
    {
      dbStorage: { dialect: "sqlite" } as never,
      collections: [collection],
      entities: [ExtraEntity],
      dataSourceOptions: { logging: true },
    },
    { dialect: "sqlite", createDataSource },
  );
  expect(createDataSource).toHaveBeenLastCalledWith({ dialect: "sqlite" }, [Todo, ExtraEntity], {
    logging: true,
  });
});

test("the adapter rejects a storage of another dialect", () => {
  expect(() =>
    createTypeOrmProxyDBAdapter(
      { dbStorage: { dialect: "postgres" } as never, collections: [collection] },
      { dialect: "sqlite", createDataSource: vi.fn() },
    ),
  ).toThrow("built for sqlite but the storage speaks postgres");
});

test("initialize opens the data source once, again after a failure or a close", async () => {
  const { db } = makeDb();
  let finish!: () => void;
  db.initialize.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => {
          Object.assign(db, { isInitialized: true });
          resolve(db);
        };
      }),
  );
  const adapter = adapterFor(db);
  // Concurrent calls share one opening.
  const first = adapter.initialize!();
  const second = adapter.initialize!();
  finish();
  await Promise.all([first, second]);
  expect(db.initialize).toHaveBeenCalledOnce();
  await adapter.initialize!();
  expect(db.initialize).toHaveBeenCalledOnce();

  // Closed, it opens again; a failed opening is tried again.
  Object.assign(db, { isInitialized: false });
  db.initialize.mockRejectedValueOnce(new Error("cannot open"));
  await expect(adapter.initialize!()).rejects.toThrow("cannot open");
  await adapter.initialize!();
  expect(db.initialize).toHaveBeenCalledTimes(3);
});
