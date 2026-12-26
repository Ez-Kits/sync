import { make } from "ez-demo";

export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}
const titles = [
  "Find Orion",
  "Clean the lens",
  "Map the comet",
  "Name a star",
  "Charge the lamp",
  "Watch for meteors",
];
let next = 0;

export const newTodo = (title = titles[next++ % titles.length]!): Todo => ({
  id: crypto.randomUUID(),
  title,
  completed: false,
  updatedAt: Date.now(),
});

export const lines = (todos: { title?: unknown; completed?: unknown }[]) =>
  todos.map(({ title, completed }) =>
    make("span", completed ? "empty" : "", `${title}${completed ? " (done)" : ""}`),
  );
