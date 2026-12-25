/**
 * Runs the conformance suite (`crates/ezsync-conformance/scenarios`) against this TypeScript
 * core. The Rust core runs the same files, so both are held to one description of the sync
 * rules. See `crates/ezsync-conformance/src/lib.rs` for the scenario format.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { PushConflictError, PushRejectedError } from "../src/sync-handler";
import { fixture, settle } from "./helpers/sync-fixture";

type Row = Record<string, unknown>;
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

const dir = join(import.meta.dirname, "../../../crates/ezsync-conformance/scenarios");
const scenarios: Scenario[] = readdirSync(dir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Scenario);

/** Let the handler's promise chains run until pushes and pulls have settled. */
async function idle() {
  for (let i = 0; i < 6; i += 1) await settle();
}

function resolverFor(resolver: Scenario["resolver"]) {
  if (resolver === undefined) return undefined;
  return () => {
    if (resolver === "throw") throw new Error("resolver failed");
    return resolver;
  };
}

async function run(scenario: Scenario, scope: "global" | "collection") {
  let server: Required<Server> = { rejects: [], conflicts: {}, ...scenario.server };
  const answered = new Set<string>();
  const accepted: string[] = [];
  const acceptedRevs: Record<string, number> = {};
  const parked: Array<{ event: { eventId: string }; discard: () => Promise<void> }> = [];
  const f = fixture(scope, {
    resolveConflict: resolverFor(scenario.resolver),
    onPushRejected: (rejection: (typeof parked)[number]) => parked.push(rejection),
  });
  if (scenario.revisioned) Object.assign(f.adapter, { revisionedCollections: ["todos"] });
  f.adapter.push.mockImplementation(async ({ events, commitChanges }: any) => {
    if (events.some((event: any) => server.rejects.includes(event.eventId))) {
      throw new PushRejectedError("permission-denied");
    }
    const conflicting = events.find(
      (event: any) => server.conflicts[event.eventId] && !answered.has(event.eventId),
    );
    if (conflicting) {
      answered.add(conflicting.eventId);
      throw new PushConflictError(
        server.conflicts[conflicting.eventId]!.map((change) => ({
          ...change,
          collection: "todos",
        })) as never,
      );
    }
    for (const event of events) {
      accepted.push(event.eventId);
      if (event.rev !== undefined) acceptedRevs[event.eventId] = event.rev;
    }
    await commitChanges({ events });
  });

  for (const [id, row] of Object.entries(scenario.given?.rows ?? {})) f.rows.set(id, row as never);
  await f.ready;
  for (const [recordId, rev] of Object.entries(scenario.given?.revisions ?? {})) {
    await f.store.upsertRevision({ collection: "todos", recordId, rev });
  }
  if (scenario.given?.checkpoint !== undefined) await f.setCheckpoint(scenario.given.checkpoint);

  for (const step of scenario.steps) {
    if (step === "start") {
      await f.start();
      await vi.waitFor(() => expect(f.streams.length).toBeGreaterThan(0));
      await idle();
    } else if (step === "sync") {
      f.notifyOutboxChanged();
      await idle();
    } else if (step === "retryRejected") {
      f.retryRejectedPushes();
      await idle();
    } else if ("write" in step) {
      const { id, type, recordId, data } = step.write;
      if (type === "delete") f.rows.delete(recordId);
      else if (type === "create") f.rows.set(recordId, { id: Number(recordId), ...data } as never);
      else f.rows.set(recordId, { ...f.rows.get(recordId), ...data } as never);
      await f.store.appendEvents([
        {
          id,
          type,
          collection: "todos",
          recordId,
          data: { id: Number(recordId), ...(type === "delete" ? {} : data) },
          createdAt: 1,
        },
      ]);
    } else if ("pull" in step) {
      const stream = f.streams.at(-1)!.options;
      stream.commitChanges({
        changes: step.pull.changes.map((change) => ({ ...change, collection: "todos" })),
        checkpoint: { todos: step.pull.checkpoint },
      });
      await idle();
    } else if ("server" in step) {
      server = { rejects: [], conflicts: {}, ...step.server };
    } else if ("discard" in step) {
      const rejection = parked.find(({ event }) => event.eventId === step.discard);
      expect(rejection, `no parked event ${step.discard}`).toBeDefined();
      await rejection!.discard();
      await idle();
    } else {
      const want = step.expect;
      if (want.rows) expect(Object.fromEntries(f.rows)).toEqual(want.rows);
      const pending = await f.store.getPendingEvents();
      if (want.pending) expect(pending.map(({ id }) => id)).toEqual(want.pending);
      if (want.pendingCount !== undefined) expect(pending).toHaveLength(want.pendingCount);
      if (want.accepted) expect(accepted).toEqual(want.accepted);
      if (want.acceptedRevs) expect(acceptedRevs).toEqual(want.acceptedRevs);
      if (want.parked) expect(parked.map(({ event }) => event.eventId)).toEqual(want.parked);
      for (const [recordId, rev] of Object.entries(want.revisions ?? {})) {
        expect(
          await f.store.getRevision({ collection: "todos", recordId }),
          `rev of ${recordId}`,
        ).toBe(rev ?? undefined);
      }
      if (want.checkpoint !== undefined) {
        expect(await f.checkpoint()).toBe(want.checkpoint ?? undefined);
      }
      if (want.streams !== undefined) {
        // A failed stream reconnects after a short backoff.
        await vi.waitFor(() => expect(f.streams).toHaveLength(want.streams!));
      }
    }
  }
  f.dispose();
}

describe("conformance", () => {
  test("the suite has scenarios", () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(20);
  });
  for (const scenario of scenarios) {
    for (const scope of scenario.scopes ?? ["global", "collection"]) {
      test(`${scope}: ${scenario.name}: ${scenario.description}`, () => run(scenario, scope));
    }
  }
});
