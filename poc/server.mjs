// A stand-in for the Durable Object server, in memory, with its rules: a write must carry the
// record's stored rev + 1 or the whole push is a conflict; pulls page through a seq log.
// Same message bodies as packages/sync-durable-object/src/protocol.ts, over HTTP.
import { createServer } from "node:http";

const records = new Map(); // "collection\0id" -> { collection, id, rev, seq, deleted, data, writer }
let seq = 0;

function push({ clientId, events }) {
  const conflicts = [];
  for (const e of events) {
    const r = records.get(`${e.collection}\0${e.id}`);
    const rev = r?.rev ?? 0;
    if (r && r.writer === clientId && e.rev <= rev) continue; // a resend of our own write
    if (e.rev !== rev + 1)
      conflicts.push({
        collection: e.collection,
        id: e.id,
        rev,
        deleted: r?.deleted ?? true,
        ...(r && !r.deleted ? { data: r.data } : {}),
      });
  }
  if (conflicts.length) return { ok: false, reason: "conflict", records: conflicts };
  const applied = [];
  for (const e of events) {
    const key = `${e.collection}\0${e.id}`;
    const r = records.get(key);
    if (r && r.writer === clientId && e.rev <= r.rev) {
      applied.push({ eventId: e.eventId, rev: e.rev });
      continue;
    }
    const data = e.type === "create" ? { ...e.data } : { ...r?.data, ...e.data };
    records.set(key, {
      collection: e.collection,
      id: e.id,
      rev: e.rev,
      seq: ++seq,
      deleted: e.type === "delete",
      data,
      writer: clientId,
    });
    applied.push({ eventId: e.eventId, rev: e.rev });
  }
  console.log(`[server] push from ${clientId?.slice(0, 8)}: ${applied.length} applied`);
  return { ok: true, applied };
}

function pull({ checkpoints, limit = 500 }) {
  const all = [...records.values()]
    .filter((r) => r.collection in checkpoints && r.seq > (checkpoints[r.collection] ?? 0))
    .sort((a, b) => a.seq - b.seq);
  const page = all.slice(0, limit);
  const next = {};
  for (const r of page) next[r.collection] = r.seq;
  return {
    changes: page.map(({ collection, id, seq, rev, deleted, data }) => ({
      collection,
      id,
      seq,
      rev,
      deleted,
      ...(deleted ? {} : { data }),
    })),
    checkpoints: next,
    hasMore: all.length > page.length,
  };
}

const port = Number(process.argv[2] ?? 8787);
createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const handler = { "/push": push, "/pull": pull }[req.url];
  if (req.method !== "POST" || !handler) return res.writeHead(404).end();
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify(handler(JSON.parse(body))));
}).listen(port, () => console.log(`[server] listening on http://localhost:${port}`));
