/**
 * Runs the conformance suite (`crates/ezsync-conformance/scenarios`) against the WASM engine
 * on sql.js and PGlite, once per adapter scope. The Rust tests run it on rusqlite and the
 * TypeScript core runs it in `packages/client-core/tests/conformance.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  Engine,
  Store,
  TestHost,
  appendEvents,
  keyString,
  pglite,
  sqljs,
  type Row,
  type Sink,
} from "./host.ts";

type ChangeType = "create" | "update" | "delete";
interface RemoteChange {
  type: ChangeType;
  data?: Row;
  id?: unknown;
  rev?: number;
}
interface Server {
  rejects?: string[];
  conflicts?: Record<string, RemoteChange[]>;
}
interface Expect {
  rows?: Record<string, Row>;
  pending?: string[];
  pendingCount?: number;
  accepted?: string[];
  acceptedRevs?: Record<string, number>;
  parked?: string[];
  revisions?: Record<string, number | null>;
  checkpoint?: string | null;
  streams?: number;
}
type Step =
  | "start"
  | "sync"
  | "retryRejected"
  | { write: { id: string; type: ChangeType; recordId: string; data?: Row } }
  | { pull: { changes: RemoteChange[]; checkpoint: string } }
  | { server: Server }
  | { discard: string }
  | { expect: Expect };
interface Scenario {
  name: string;
  description: string;
  scopes?: Array<"global" | "collection">;
  revisioned?: boolean;
  resolver?: "local" | "remote" | "throw" | { data: Row };
  server?: Server;
  given?: { rows?: Record<string, Row>; revisions?: Record<string, number>; checkpoint?: string };
  steps: Step[];
}

const dir = join(import.meta.dirname, "../../ezsync-conformance/scenarios");
const scenarios: Scenario[] = readdirSync(dir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Scenario);

const remote = (change: RemoteChange) => ({ ...change, collection: "todos" });

async function run(
  scenario: Scenario,
  scope: "global" | "collection",
  dialect: "sqlite" | "postgres",
) {
  let server: Required<Server> = { rejects: [], conflicts: {}, ...scenario.server };
  const answered = new Set<string>();
  const accepted: string[] = [];
  const acceptedRevs: Record<string, number> = {};
  const parked: string[] = [];
  const streams: Sink[] = [];
  const db = dialect === "sqlite" ? sqljs() : await pglite();
  const host = new TestHost(db, {
    async push(events, _clientId, ack) {
      const ids = events.map((event) => event.eventId as string);
      if (ids.some((id) => server.rejects.includes(id))) {
        return JSON.stringify({ rejected: "permission-denied" });
      }
      const conflicting = ids.find((id) => server.conflicts[id] && !answered.has(id));
      if (conflicting !== undefined) {
        answered.add(conflicting);
        return JSON.stringify({ conflict: server.conflicts[conflicting]!.map(remote) });
      }
      for (const event of events) {
        accepted.push(event.eventId as string);
        if (event.rev !== undefined) acceptedRevs[event.eventId as string] = event.rev as number;
      }
      await ack.acknowledge(events);
      return undefined;
    },
    pull: (_checkpoints, sink) => streams.push(sink),
    resolve() {
      const resolver = scenario.resolver!;
      if (resolver === "throw") throw new Error("resolver failed");
      return resolver;
    },
    pushRejected: (event) => parked.push(event.eventId as string),
  });
  await host.setup();
  const engine = new Engine(
    host,
    JSON.stringify({
      dialect,
      resolver: scenario.resolver !== undefined,
      keys: [{ collection: "todos", primaryKey: "id" }],
      channels: [
        {
          name: scope === "global" ? "global" : "todos",
          collections: ["todos"],
          revisioned: scenario.revisioned ? ["todos"] : [],
        },
      ],
    }),
  );
  await engine.initialize();
  const store = new Store(dialect);
  for (const [id, row] of Object.entries(scenario.given?.rows ?? {})) {
    await host.putRow(db.query, id, row);
  }
  for (const [recordId, rev] of Object.entries(scenario.given?.revisions ?? {})) {
    await store.upsertRevision(host, "todos", recordId, rev);
  }
  if (scenario.given?.checkpoint !== undefined) {
    await store.saveCheckpoint(host, "todos", scenario.given.checkpoint);
  }

  const label = (what: string) => `${dialect} ${scope}: ${scenario.name}: ${what}`;
  for (const step of scenario.steps) {
    if (step === "start") {
      engine.start(0);
      await host.idle();
    } else if (step === "sync") {
      engine.notifyOutboxChanged(["todos"]);
      await host.idle();
    } else if (step === "retryRejected") {
      engine.retryRejected();
      await host.idle();
    } else if ("write" in step) {
      const { id, type, recordId, data } = step.write;
      const key = Number(recordId);
      const fields = { id: key, ...data };
      const current = await host.getRow(db.query, recordId);
      await host.putRow(
        db.query,
        recordId,
        type === "delete" ? undefined : type === "create" ? fields : { ...current, ...fields },
      );
      await appendEvents(
        store,
        host,
        JSON.stringify([
          {
            id,
            type,
            collection: "todos",
            data: type === "delete" ? { id: key } : fields,
            recordId,
            createdAt: 1,
          },
        ]),
      );
    } else if ("pull" in step) {
      const sink = streams.at(-1);
      expect(sink, label("no pull stream")).toBeDefined();
      sink!.commit(
        JSON.stringify(step.pull.changes.map(remote)),
        JSON.stringify({ todos: step.pull.checkpoint }),
        false,
      );
      await host.idle();
    } else if ("server" in step) {
      server = { rejects: [], conflicts: {}, ...step.server };
    } else if ("discard" in step) {
      expect(parked, label("no parked event")).toContain(step.discard);
      await engine.discard(step.discard);
      await host.idle();
    } else {
      const want = step.expect;
      if (want.rows) {
        const rows = await host.rows();
        expect(rows, label("rows")).toEqual(
          Object.fromEntries(Object.entries(want.rows).map(([id, row]) => [keyString(id), row])),
        );
      }
      const pending = (JSON.parse(await store.pendingEvents(host)) as Row[]).map(
        (event) => event.id,
      );
      if (want.pending) expect(pending, label("pending")).toEqual(want.pending);
      if (want.pendingCount !== undefined) {
        expect(pending, label("pending count")).toHaveLength(want.pendingCount);
      }
      if (want.accepted) expect(accepted, label("accepted")).toEqual(want.accepted);
      if (want.acceptedRevs)
        expect(acceptedRevs, label("accepted revs")).toEqual(want.acceptedRevs);
      if (want.parked) expect(parked, label("parked")).toEqual(want.parked);
      for (const [recordId, rev] of Object.entries(want.revisions ?? {})) {
        expect(await store.revision(host, "todos", recordId), label(`rev of ${recordId}`)).toBe(
          rev ?? undefined,
        );
      }
      if (want.checkpoint !== undefined) {
        expect(await store.checkpoint(host, "todos"), label("checkpoint")).toBe(
          want.checkpoint ?? undefined,
        );
      }
      if (want.streams !== undefined) {
        expect(streams, label("streams")).toHaveLength(want.streams);
      }
    }
  }
  engine.stop(0);
  await host.idle();
  engine.free();
  store.free();
  await db.close();
}

describe("conformance on the WASM engine", () => {
  test("the suite has scenarios", () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(20);
  });
  for (const dialect of ["sqlite", "postgres"] as const) {
    for (const scenario of scenarios) {
      for (const scope of scenario.scopes ?? ["global", "collection"]) {
        test(`${dialect === "sqlite" ? "sql.js" : "PGlite"} ${scope}: ${scenario.name}`, () =>
          run(scenario, scope, dialect));
      }
    }
  }
});
