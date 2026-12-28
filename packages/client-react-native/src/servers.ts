import { answerWith, type EngineRequest } from "./bridge.ts";
import { toError } from "./errors.ts";
import type { Ask, Failure, OpenConfig } from "./messages.ts";
import type { ChangeEvent, DurableObject, PullOptions, SyncAdapter } from "./types.ts";

export type SyncServer = DurableObject | SyncAdapter;

type AskOf<Kind extends Ask["kind"]> = Extract<Ask, { kind: Kind }>;

/**
 * The Durable Object to sync with (`@ez-kits/sync-durable-object/server`).
 *
 * `url` is your sync route, such as `https://app.example.com/api/sync`. `token` gets a token that
 * your server checks: it runs on every connect, and when the server wants a new one. If it throws,
 * the client tries again later.
 */
export function durableObject(options: Omit<DurableObject, "kind">): DurableObject {
  return { kind: "durableObject", ...options };
}

export function isDurableObject(server: SyncServer): server is DurableObject {
  return "kind" in server && server.kind === "durableObject";
}

/** The servers as the engine opens them. */
export function describeServers(
  servers: readonly SyncServer[],
  collections: readonly string[],
): OpenConfig["servers"] {
  const listed = new Set(servers.flatMap((server) => server.collections?.map(String) ?? []));
  return servers.map((server) => {
    const names = server.collections?.map(String);
    if (isDurableObject(server)) {
      return { kind: "durableObject", collections: names, url: server.url };
    }
    const revisioned = new Set(server.revisionedCollections?.map(String));
    const synced = names ?? collections.filter((name) => !listed.has(name));
    const count = synced.filter((name) => revisioned.has(name)).length;
    if (count > 0 && count < synced.length) {
      throw new Error(
        "ez_sync: an adapter keeps revisions for all of its collections or for none. " +
          "Use one adapter for each kind.",
      );
    }
    return { kind: "custom", collections: names, keepsRevisions: count > 0 };
  });
}

const jsonSerializer = {
  serialize: (checkpoint: unknown) => JSON.stringify(checkpoint),
  deserialize: (value: string) => JSON.parse(value) as unknown,
};

/** Runs an adapter's pull until the engine stops it or it fails. */
export async function runPull(
  adapter: SyncAdapter,
  ask: AskOf<"pull">,
  request: EngineRequest,
): Promise<void> {
  const serializer = adapter.checkpointSerializer ?? jsonSerializer;
  let isOver = false;
  let cleanUp: (() => void) | undefined;
  request.onEnd = () => {
    isOver = true;
    cleanUp?.();
  };
  const fail = (error: unknown) => request.fail({ message: toError(error).message });
  const options = {
    commitChanges: ({ changes, checkpoint, preview = false }) => {
      const checkpoints = Object.fromEntries(
        Object.entries(checkpoint)
          .filter(([, value]) => value !== undefined)
          .map(([name, value]) => [name, serializer.serialize(value)]),
      );
      request.deliver({ kind: "commit", changes, checkpoints, preview });
    },
    onError: fail,
    onCaughtUp: (collections) => request.deliver({ kind: "caughtUp", collections }),
    onPreviewed: (preview) => request.deliver({ kind: "previewed", ...preview }),
    onCount: (count) => request.deliver({ kind: "count", ...count }),
  } satisfies PullOptions;
  try {
    const checkpoint = Object.fromEntries(
      Object.entries(ask.checkpoints).map(([name, value]) => [name, serializer.deserialize(value)]),
    );
    const stop = await adapter.pull({ checkpoint, ...options });
    if (typeof stop !== "function") return;
    if (isOver) stop();
    else cleanUp = stop;
  } catch (error) {
    fail(error);
  }
}

function describePushError(error: unknown): Failure {
  const { permanent, events } = Object(error) as { permanent?: unknown; events?: unknown };
  return {
    message: toError(error).message,
    permanent: permanent === true,
    events: Array.isArray(events) ? (events as ChangeEvent[]) : undefined,
  };
}

/** Sends writes with an adapter. */
export function runPush(
  adapter: SyncAdapter,
  { events, clientId }: AskOf<"push">,
  request: EngineRequest,
): Promise<void> {
  const run = async () => {
    const left = new Set(events.map((event) => event.eventId!));
    const commits: Promise<void>[] = [];
    await adapter.push({
      events,
      clientId,
      commitChanges: ({ events: saved }) => {
        const ids = saved.flatMap(({ eventId }) => eventId ?? []);
        for (const id of ids) left.delete(id);
        const commit = request.accept(ids);
        commits.push(commit);
        return commit;
      },
    });
    await Promise.all(commits);
    if (left.size > 0) {
      throw new Error(
        `ez_sync: the adapter's push ended without commitChanges for ${left.size} of ` +
          `${events.length} writes`,
      );
    }
  };
  return answerWith(request, run, describePushError);
}
