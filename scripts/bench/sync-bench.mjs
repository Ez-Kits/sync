// Times the sync client through its public API, so the same script measures any checkout:
//
//   vp node scripts/bench/sync-bench.mjs [repo root] [sqlite|postgres] [runs]
//
// - "1k writes": 1,000 inserts one after another, each its own transaction with its outbox
//   event, with sync stopped.
// - "10k pull": 10,000 remote changes delivered in pages of 1,000, applied to the app's table
//   until `waitForPulled()` resolves.
//
// Drizzle tables on sql.js (sqlite) or PGlite (postgres), in memory. Packages are loaded from
// `<root>/packages/*/dist`, so build them first (`vp run --filter './packages/*' build`).
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? ".");
const dialect = process.argv[3] ?? "sqlite";
const runs = Number(process.argv[4] ?? 3);
const require = createRequire(resolve(root, "packages/client-drizzle/package.json"));
const load = (name) => import(pathToFileURL(require.resolve(name)).href);

const core = await load("@ez-kits/sync-client-core");
const drizzle = await load("@ez-kits/sync-client-drizzle-adapter");
const sqlite = dialect === "sqlite";
const adapterEntry = sqlite
  ? "@ez-kits/sync-client-drizzle-adapter/sqlite"
  : "@ez-kits/sync-client-drizzle-adapter/pg";
const adapters = await load(adapterEntry);
const table = sqlite
  ? await load("drizzle-orm/sqlite-core").then(({ sqliteTable, text, integer }) =>
      sqliteTable("todos", {
        id: text().primaryKey(),
        title: text().notNull(),
        done: integer().notNull(),
      }),
    )
  : await load("drizzle-orm/pg-core").then(({ pgTable, text, integer }) =>
      pgTable("todos", {
        id: text().primaryKey(),
        title: text().notNull(),
        done: integer().notNull(),
      }),
    );
const storage = await import(
  pathToFileURL(
    resolve(root, `packages/client-storage-${sqlite ? "sqljs" : "pglite"}/dist/worker.mjs`),
  ).href
);
const open = sqlite ? storage.openSqlJsEngine : storage.openPGliteEngine;

const collection = drizzle.defineDrizzleCollection({ name: "todos", table });
const createAdapter = sqlite
  ? adapters.createDrizzleSqliteDBAdapter
  : adapters.createDrizzlePgDBAdapter;

function memorySyncAdapter() {
  const pulls = new Set();
  return {
    deliver(changes) {
      for (const pull of pulls) pull(changes);
    },
    pull({ commitChanges, onCaughtUp }) {
      const pull = ({ changes, last }) => {
        commitChanges({ changes, checkpoint: { todos: changes.length } });
        if (last) onCaughtUp?.();
      };
      pulls.add(pull);
      return () => void pulls.delete(pull);
    },
    async push({ events, commitChanges }) {
      await commitChanges({ events });
    },
  };
}

async function client(syncAdapter) {
  const dbStorage = core.createLocalDBStorage({
    dialect,
    key: crypto.randomUUID(),
    open: async () => {
      const engine = await open();
      if (process.env.BENCH_COUNT) {
        const exec = engine.exec.bind(engine);
        engine.exec = (query) => {
          globalThis.statements = (globalThis.statements ?? 0) + 1;
          console.log(JSON.stringify(query));
          (globalThis.sqls ??= new Map()).set(
            query.sql.slice(0, 60),
            (globalThis.sqls.get(query.sql.slice(0, 60)) ?? 0) + 1,
          );
          const t = performance.now();
          const r = exec(query);
          return r.then(
            (x) => ((globalThis.inExec = (globalThis.inExec ?? 0) + performance.now() - t), x),
          );
        };
      }
      await engine.exec({
        sql: "CREATE TABLE todos (id text PRIMARY KEY, title text NOT NULL, done integer NOT NULL)",
        params: [],
      });
      return engine;
    },
  });
  const dbAdapter = createAdapter({ dbStorage, collections: [collection] });
  return core.createSyncClient({ collections: [collection], dbAdapter, syncAdapter });
}

async function writes() {
  // Synced but not started: each write leaves its outbox event, as offline.
  const c = await client(memorySyncAdapter());
  await c.collections.todos.getMany();
  const started = performance.now();
  for (let i = 0; i < 1_000; i += 1) {
    await c.collections.todos.insert({ id: `t${i}`, title: "x", done: 0 });
  }
  const ms = performance.now() - started;
  await c.dispose();
  return ms;
}

async function pull() {
  const syncAdapter = memorySyncAdapter();
  const c = await client(syncAdapter);
  await c.collections.todos.getMany();
  c.startSync();
  await new Promise((done) => setTimeout(done, 50));
  const started = performance.now();
  for (let page = 0; page < 10; page += 1) {
    const changes = Array.from({ length: 1_000 }, (_, i) => ({
      type: "update",
      collection: "todos",
      data: { id: `r${page * 1_000 + i}`, title: "remote", done: 1 },
    }));
    syncAdapter.deliver({ changes, last: page === 9 });
  }
  await c.waitForPulled();
  const ms = performance.now() - started;
  const rows = await c.collections.todos.getMany();
  if (rows.length !== 10_000) throw new Error(`pulled ${rows.length} rows`);
  await c.dispose();
  return ms;
}

const only = process.env.BENCH_ONLY;
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const results = { root, dialect };
for (const [name, run] of [
  ["1k writes", writes],
  ["10k pull", pull],
]) {
  if (only && only !== name) continue;
  const times = [];
  for (let i = 0; i < runs; i += 1) times.push(await run());
  results[name] = Math.round(median(times));
}
console.log(JSON.stringify(results));
if (process.env.BENCH_COUNT) console.log(globalThis.statements, Math.round(globalThis.inExec));
