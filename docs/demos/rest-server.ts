/**
 * The server that "Your own backend" describes, in memory. It answers `fetch`
 * for one address, so the guide's adapter runs as it is.
 */
interface Row {
  id: string;
  deleted: boolean;
  data?: Record<string, unknown>;
  deletedAt?: number;
  cursor: number;
}
interface PushedEvent {
  eventId: string;
  collection: string;
  type: "create" | "update" | "delete";
  id: string;
  data?: Record<string, unknown>;
}

export function startServer(baseUrl = "https://api.example.com") {
  const tables = new Map<string, Map<string, Row>>();
  const saved = new Set<string>();
  const listeners = new Set<() => void>();
  let cursor = 0;
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };

  const server = {
    baseUrl,
    /** How long a push takes, in milliseconds. */
    delay: 150,
    /** Fails this many pushes, as a bad connection does. */
    failures: 0,
    /** Says no to a write, as security rules would. */
    refuses: (_event: PushedEvent) => false,
    requests: 0,
    rows: (name = "todos") =>
      [...table(name).values()].filter((row) => !row.deleted).map((row) => row.data!),
    /** A write that comes from another device. */
    write(data: { id: string } & Record<string, unknown>, name = "todos") {
      const before = table(name).get(data.id)?.data;
      table(name).set(data.id, { id: data.id, deleted: false, data: { ...before, ...data }, cursor: ++cursor });
      changed();
    },
    onChange(listener: () => void) {
      listeners.add(listener);
      listener();
    },
  };

  const answer = (status: number, body: unknown = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const address = String(input instanceof Request ? input.url : input);
    if (!address.startsWith(baseUrl)) return real(input, init);
    server.requests++;
    const url = new URL(address);
    const name = /^\/sync\/(\w+)$/.exec(url.pathname)?.[1];
    if (name) {
      const since = Number(url.searchParams.get("since") || 0);
      const rows = [...table(name).values()]
        .filter((row) => row.cursor > since)
        .sort((a, b) => a.cursor - b.cursor);
      return answer(200, { changes: rows, cursor: String(rows.at(-1)?.cursor ?? since) });
    }
    await new Promise((done) => setTimeout(done, server.delay));
    if (server.failures > 0) {
      server.failures--;
      return answer(503);
    }
    const { events } = JSON.parse(String(init!.body)) as { events: PushedEvent[] };
    if (events.some(server.refuses)) return answer(403);
    for (const event of events) {
      if (saved.has(event.eventId)) continue;
      saved.add(event.eventId);
      const before = table(event.collection).get(event.id)?.data;
      table(event.collection).set(
        event.id,
        event.type === "delete"
          ? { id: event.id, deleted: true, deletedAt: Date.now(), cursor: ++cursor }
          : { id: event.id, deleted: false, data: { ...before, ...event.data }, cursor: ++cursor },
      );
    }
    changed();
    return answer(200);
  };
  return server;
}
