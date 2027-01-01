import type { SyncAdapterFor } from "@ez-kits/sync-client-core";
import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import type { createDrizzleSqliteDBAdapter } from "@ez-kits/sync-client-drizzle-adapter/sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { startSolid } from "./solid.ts";
import { startSvelte } from "./svelte.ts";
import { startVue } from "./vue.ts";

// The test pages of Electron and Tauri share this folder.

export const todos = sqliteTable("todos", { id: text().primaryKey(), title: text().notNull() });
const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });
export const collections = [todosCollection] as const;

type Collections = typeof collections;

export interface ClientOptions {
  collections: Collections;
  dbAdapter: ReturnType<typeof createDrizzleSqliteDBAdapter<Collections>>;
  syncAdapter: SyncAdapterFor<Collections>;
}

/** Each creates a client and mounts a component that shows the titles, with commas between. */
const frameworks = { solid: startSolid, svelte: startSvelte, vue: startVue };

/** Start the framework that the page's address names, as in `?framework=vue`. */
export function startFramework(options: ClientOptions) {
  const name = new URLSearchParams(location.search).get("framework");
  if (!name) return undefined;
  const root = document.body.appendChild(document.createElement("main"));
  return {
    client: frameworks[name as keyof typeof frameworks](options, root),
    titles: () => root.textContent.trim().split(",").filter(Boolean),
  };
}
