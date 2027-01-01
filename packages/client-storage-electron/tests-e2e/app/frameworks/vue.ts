import { createSyncClientVue } from "@ez-kits/sync-client-vue";
import { createApp } from "vue";
import { todos, type ClientOptions } from "./index.ts";

export function startVue(options: ClientOptions, root: HTMLElement) {
  const { syncClient, useLiveQuery } = createSyncClientVue(options);
  createApp({
    setup() {
      const { data } = useLiveQuery({
        collections: ["todos"],
        query: (db) => db.select().from(todos).orderBy(todos.title),
      });
      return () => data.value?.map((row) => row.title).join(",");
    },
  }).mount(root);
  return syncClient;
}
