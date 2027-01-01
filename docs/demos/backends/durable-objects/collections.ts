import { defineDrizzleCollection } from "@ez-kits/sync-client-drizzle-adapter";
import { todos } from "./1-one-schema-for-client-and-server/shared/schema";
import { lists, todos as todosOfLists } from "./delete-rows-together/shared/schema";

export const todosCollection = defineDrizzleCollection({ name: "todos", table: todos });

export const listsCollection = defineDrizzleCollection({ name: "lists", table: lists });
export const listTodosCollection = defineDrizzleCollection({ name: "todos", table: todosOfLists });
