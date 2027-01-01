import { createSyncClientSvelte } from "@ez-kits/sync-client-svelte";
import { mount } from "svelte";
import { todos, type ClientOptions } from "./index.ts";
import Titles from "./Titles.svelte";

export function startSvelte(options: ClientOptions, root: HTMLElement) {
  const { syncClient, useLiveQuery } = createSyncClientSvelte(options);
  const useTodos = () =>
    useLiveQuery({
      collections: ["todos"],
      query: (db) => db.select().from(todos).orderBy(todos.title),
    });
  mount(Titles, { target: root, props: { useTodos } });
  return syncClient;
}
