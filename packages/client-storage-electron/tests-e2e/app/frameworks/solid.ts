import { createSyncClientSolid } from "@ez-kits/sync-client-solid";
import { render } from "@solidjs/web";
import { createMemo } from "solid-js";
import { todos, type ClientOptions } from "./index.ts";

export function startSolid(options: ClientOptions, root: HTMLElement) {
  const { syncClient, useLiveQuery } = createSyncClientSolid(options);
  render(() => {
    const list = useLiveQuery({
      collections: ["todos"],
      query: (db) => db.select().from(todos).orderBy(todos.title),
    });
    const text = createMemo(() => list.data?.map((row) => row.title).join(","));
    // What the JSX `{text()}` compiles to.
    return text as unknown as string;
  }, root);
  return syncClient;
}
