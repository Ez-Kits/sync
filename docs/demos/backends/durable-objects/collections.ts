import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { lists, todos } from "./1-one-schema-for-client-and-server/shared/schema";

export const listsCollection = defineDrizzleCollection({ name: "lists", table: lists });
export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });
