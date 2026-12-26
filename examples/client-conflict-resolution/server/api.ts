import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite-plus";

/**
 * A tiny sync backend, kept in memory by the dev server. It follows the contract in
 * docs/extending/custom-sync-adapter.md:
 *
 *   GET  /api/sync/<collection>?since=<cursor>  → { changes, cursor }
 *   POST /api/sync  { events }                  → 200, or 422 when an event is refused
 *
 * Restarting the server forgets everything. Clear the site's data in the browser to start the
 * devices over too.
 */
interface Row {
  /** The change's sequence number: the cursor a device pulls from. */
  seq: number;
  id: string;
  deleted: boolean;
  data?: Record<string, unknown>;
  deletedAt?: number;
}

interface PushedEvent {
  eventId: string;
  collection: string;
  type: "insert" | "update" | "delete";
  id: string;
  data?: Record<string, unknown>;
}

let seq = 0;
/** The latest change of each record, per collection. Deletes stay as tombstones. */
const tables = new Map<string, Map<string, Row>>();
/** Event ids already applied: a retried push is skipped, not applied twice. */
const applied = new Set<string>();

const table = (name: string) => {
  if (!tables.has(name)) tables.set(name, new Map());
  return tables.get(name)!;
};

function pull(collection: string, since: number) {
  const changes = [...table(collection).values()]
    .filter((row) => row.seq > since)
    .sort((a, b) => a.seq - b.seq);
  const cursor = changes.at(-1)?.seq ?? since;
  return {
    changes: changes.map(({ seq: _seq, ...change }) => change),
    cursor: String(cursor),
  };
}

function push(events: PushedEvent[]) {
  // Check every event first, so a refused request saves nothing.
  if (events.some((event) => typeof event.id !== "string" || !event.collection)) return 422;
  for (const event of events) {
    if (applied.has(event.eventId)) continue;
    applied.add(event.eventId);
    const rows = table(event.collection);
    if (event.type === "delete") {
      rows.set(event.id, { seq: ++seq, id: event.id, deleted: true, deletedAt: Date.now() });
    } else {
      // Updates carry only the changed fields: merge them into the stored record.
      const data = { ...rows.get(event.id)?.data, ...event.data };
      rows.set(event.id, { seq: ++seq, id: event.id, deleted: false, data });
    }
  }
  return 200;
}

async function readJson(req: IncomingMessage) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return JSON.parse(body || "{}");
}

function send(res: ServerResponse, status: number, body: unknown = {}) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const match = url.pathname.match(/^\/api\/sync(?:\/([\w-]+))?$/);
  if (!match) return next();
  try {
    if (req.method === "GET" && match[1]) {
      return send(res, 200, pull(match[1], Number(url.searchParams.get("since") || 0)));
    }
    if (req.method === "POST" && !match[1]) {
      const { events } = await readJson(req);
      return send(res, push(events ?? []));
    }
    send(res, 404);
  } catch (error) {
    send(res, 500, { error: String(error) });
  }
}

/** Serves the API from `vp dev` and `vp preview`. */
export function syncApi(): Plugin {
  return {
    name: "example-sync-api",
    configureServer: (server) => void server.middlewares.use(handle),
    configurePreviewServer: (server) => void server.middlewares.use(handle),
  };
}
