---
title: A small server
description: "A complete server to sync with: one file for Node.js, and Postgres."
---

This is a whole sync server in one file. It stores the records in Postgres, and speaks the protocol that the REST adapters in these docs use: [on the web](custom.md#example%3A-a-rest-api), in [Swift](../ios/own-server.md), in [Kotlin](../android/own-server.md) and in [React Native](../react-native/own-server.md). Use it to try your own backend, or as the start of one.

You need Node.js 24 or newer, which runs TypeScript files directly, and a Postgres database.

## Create the tables

```sql file=schema.sql
CREATE SEQUENCE changes;

-- The newest version of every record. A deleted one stays, so that other devices hear about it.
CREATE TABLE records (
  owner text NOT NULL,
  collection text NOT NULL,
  id text NOT NULL,
  data jsonb,
  deleted boolean NOT NULL DEFAULT false,
  seq bigint NOT NULL,
  PRIMARY KEY (owner, collection, id)
);
CREATE INDEX records_by_change ON records (owner, collection, seq);

-- The writes that were applied, because a device may send one twice.
CREATE TABLE applied_events (
  owner text NOT NULL,
  event_id text NOT NULL,
  PRIMARY KEY (owner, event_id)
);
```

```bash
npm install pg
npm install -D @types/pg @types/node
createdb todos
psql todos -f schema.sql
```

## Write the server

```ts file=server.ts
import { createServer, type IncomingMessage } from "node:http";
import pg from "pg";

const COLLECTIONS = ["todos"];
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

interface Event {
  eventId: string;
  collection: string;
  type: "create" | "update" | "delete";
  id: string;
  data?: Record<string, unknown> | null;
}

/** An answer other than 200. */
class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Who is asking? Check the token of the request here, and throw a 401 if it is not valid. */
async function userOf(_request: IncomingMessage): Promise<string> {
  return "demo";
}

/** What a device may save. */
function check({ collection, data }: Event) {
  if (!COLLECTIONS.includes(collection)) throw new HttpError(403, "Unknown collection");
  if (typeof data?.title === "string" && data.title.length > 500) {
    throw new HttpError(422, "The title is too long");
  }
}

/** The changes after a cursor, and the cursor to ask with next time. */
async function pull(owner: string, collection: string, since: string) {
  const { rows } = await db.query(
    `SELECT id, deleted, data, seq FROM records
     WHERE owner = $1 AND collection = $2 AND seq > $3 ORDER BY seq`,
    [owner, collection, since || "0"],
  );
  return {
    changes: rows.map(({ id, deleted, data }) => ({ id, deleted, data })),
    cursor: String(rows.at(-1)?.seq ?? since),
  };
}

/** Saves every event, or none of them. */
async function push(owner: string, events: Event[]) {
  events.forEach(check);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // One push at a time for each user. Otherwise a pull could see change 8 before change 7 is
    // committed, and never ask for 7 again.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [owner]);
    for (const event of events) await apply(client, owner, event);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function apply(client: pg.PoolClient, owner: string, event: Event) {
  const applied = await client.query(
    "INSERT INTO applied_events VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [owner, event.eventId],
  );
  if (applied.rowCount === 0) return; // sent twice

  const record = [owner, event.collection, event.id];
  if (event.type === "delete") {
    await client.query(
      `UPDATE records SET deleted = true, data = NULL, seq = nextval('changes')
       WHERE owner = $1 AND collection = $2 AND id = $3`,
      record,
    );
  } else if (event.type === "update") {
    // Only the fields that changed. A record that another device deleted stays deleted.
    await client.query(
      `INSERT INTO records VALUES ($1, $2, $3, $4, false, nextval('changes'))
       ON CONFLICT (owner, collection, id)
       DO UPDATE SET data = records.data || excluded.data, seq = excluded.seq
       WHERE NOT records.deleted`,
      [...record, event.data],
    );
  } else {
    await client.query(
      `INSERT INTO records VALUES ($1, $2, $3, $4, false, nextval('changes'))
       ON CONFLICT (owner, collection, id)
       DO UPDATE SET data = excluded.data, deleted = false, seq = excluded.seq`,
      [...record, event.data],
    );
  }
}

async function handle(request: IncomingMessage) {
  const { pathname, searchParams } = new URL(request.url!, "http://localhost");
  const owner = await userOf(request);
  if (request.method === "GET" && pathname.startsWith("/sync/")) {
    const collection = pathname.slice("/sync/".length);
    if (!COLLECTIONS.includes(collection)) throw new HttpError(404, "Unknown collection");
    return pull(owner, collection, searchParams.get("since") ?? "");
  }
  if (request.method === "POST" && pathname === "/sync") {
    let body = "";
    for await (const chunk of request.setEncoding("utf8")) body += chunk;
    await push(owner, JSON.parse(body).events);
    return {};
  }
  throw new HttpError(404, "Not found");
}

createServer(async (request, response) => {
  // Lets a web page from another address, such as your dev server, use this one.
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
  if (request.method === "OPTIONS") return void response.writeHead(204).end();
  try {
    const answer = await handle(request);
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    response.writeHead(error instanceof HttpError ? error.status : 500).end();
  }
}).listen(8788, () => console.log("Syncing on http://localhost:8788"));
```

Start it:

```bash
DATABASE_URL=postgres://localhost/todos node --watch server.ts
```

Your `package.json` needs `"type": "module"`.

## Connect your app

Give the address to the adapter for your platform: `http://localhost:8788` in a browser or an iOS simulator, and `http://10.0.2.2:8788` in the Android emulator. On the web:

```ts
const syncAdapter = createRestSyncAdapter({
  baseUrl: "http://localhost:8788",
  collections: [todosCollection],
});
```

Open the app in two browsers and add a todo in one. It appears in the other within five seconds, which is how often the adapter asks.

## How it keeps the data right

- **The cursor counts changes.** Every write gives the record the next number of one sequence, so "everything after 42" is never ambiguous.
- **Pushes of one user take turns.** Two transactions can take numbers 7 and 8 and commit in the other order. The lock prevents that, so a pull never skips one.
- **A write counts once.** The id of each event is saved in the same transaction as the change.
- **All or nothing.** When `check` rejects one event, nothing of the request is saved. Ez Sync then finds the rejected write by itself and sends the others.
- **Deletes leave a mark**, so a device that was offline hears about them.

When two devices change the same field, the later push wins. To detect this and [decide yourself](../guides/conflict-resolution.md), your server has to count the writes of each record, as [Durable Objects](durable-objects.md) do.

## Before you ship it

> [!WARNING]
> `userOf` lets everyone in as the same user. Check a real token before you put this on the internet.

- Send the token from the app. The web adapter takes it in `headers`.
- Check the shape of `data` for each collection in `check`, not only the title.
- Limit the size of a request, and allow only your own site in `Access-Control-Allow-Origin`.
- Send large collections in pages, and let the adapter ask again until a page is empty.
