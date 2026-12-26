import {
  readSubprotocolToken,
  routeSyncRequest,
  SyncDurableObject,
  type SyncAuthentication,
} from "@ez-kits/sync-durable-object/server";
import { todos } from "../src/db/schema.ts";
import migrations from "./migrations.ts";

interface Env {
  SYNC: DurableObjectNamespace<TodoSync>;
}

/**
 * One object per user, holding that user's todos in its own SQLite database. The client's
 * `todos` collection maps to the same Drizzle table the browser uses.
 */
export class TodoSync extends SyncDurableObject<Env> {
  migrations = migrations;
  collections = { todos: { table: todos } };

  // Re-checks the token the client sends when it refreshes it on an open socket.
  override authenticate(token: string) {
    return verify(token);
  }

  // Refuse bad writes for good: the device parks them instead of retrying.
  override validate({ event }: Parameters<NonNullable<SyncDurableObject["validate"]>>[0]) {
    const title = event.data?.title;
    if (title !== undefined && (typeof title !== "string" || title.length > 200)) {
      return { reject: "invalid-argument" as const };
    }
    return undefined;
  }
}

/**
 * A demo token: `<user>.<expiresAt>`. A WebSocket subprotocol cannot hold `:` or spaces, so
 * tokens use `.`, as JWTs do. A real app verifies a signed token here, such as a
 * Firebase ID token or a JWT from its own auth.
 */
function verify(token: string | null | undefined): SyncAuthentication | null {
  const [user, expiresAt] = (token ?? "").split(".");
  return user && Number(expiresAt) > Date.now()
    ? { principal: { user }, expiresAt: Number(expiresAt) }
    : null;
}

export default {
  fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith("/api/sync")) {
      return new Response("Not found", { status: 404 });
    }
    // The WebSocket carries the token as a subprotocol; HTTP push and pull as a bearer token.
    const auth = verify(
      request.headers.has("Sec-WebSocket-Protocol")
        ? readSubprotocolToken(request)
        : request.headers.get("Authorization")?.replace(/^Bearer /, ""),
    );
    if (!auth) return new Response(null, { status: 401 });
    const { user } = auth.principal as { user: string };
    return routeSyncRequest(request, { namespace: env.SYNC, scope: user, ...auth });
  },
} satisfies ExportedHandler<Env>;
