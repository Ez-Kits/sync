/** The guide's own REST adapter, joined to a server in memory. */
import { startServer } from "~/rest-server";
import { createRestSyncAdapter } from "./rest-sync-adapter";
import { openAdapter, todosCollection } from "./setup";

export function withServer() {
  const server = startServer();
  const collections = [todosCollection] as const;
  return {
    server,
    parts: {
      collections: [todosCollection] as [typeof todosCollection],
      dbAdapter: openAdapter(),
      syncAdapter: createRestSyncAdapter({
        baseUrl: server.baseUrl,
        collections: [...collections],
        pollIntervalMs: 200,
      }),
    },
  };
}
