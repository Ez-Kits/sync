import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { desc } from "drizzle-orm";
import { todos, type Todo } from "./db/schema.ts";
import { client } from "./sync.ts";

const list = document.querySelector<HTMLUListElement>("#todos")!;
const form = document.querySelector<HTMLFormElement>("#new-todo")!;
const role = document.querySelector<HTMLParagraphElement>("#role")!;

// One window leads. When it closes, another one takes over.
client.subscribeRole((value) => {
  role.textContent =
    value === "leader"
      ? "This window leads: it would sync with a backend for all windows."
      : "Another window leads.";
});

// Re-runs whenever `todos` changes, in this window or any other.
client.liveQuery({
  collections: ["todos"],
  query: (db) => db.select().from(todos).orderBy(desc(todos.updatedAt)),
  onData: render,
});

function render(rows: Todo[]) {
  list.replaceChildren(
    ...rows.map((todo) => {
      const item = document.createElement("li");
      item.className = todo.completed ? "done" : "";
      const checkbox = Object.assign(document.createElement("input"), {
        type: "checkbox",
        checked: todo.completed,
      });
      checkbox.setAttribute("aria-label", `Complete ${todo.title}`);
      checkbox.onchange = () =>
        client.collections.todos.update({
          id: todo.id,
          completed: checkbox.checked,
          updatedAt: Date.now(),
        });
      const title = Object.assign(document.createElement("span"), { textContent: todo.title });
      const remove = Object.assign(document.createElement("button"), { textContent: "Delete" });
      remove.onclick = () => client.collections.todos.delete(todo.id);
      item.append(checkbox, title, remove);
      return item;
    }),
  );
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const title = form.querySelector<HTMLInputElement>("input[name=title]")!.value.trim();
  if (!title) return;
  await client.collections.todos.insert({
    id: crypto.randomUUID(),
    title,
    completed: false,
    updatedAt: Date.now(),
  });
  form.reset();
};

// Deletes the database file for every window.
document.querySelector<HTMLButtonElement>("#destroy")!.onclick = async () => {
  await client.destroy();
  location.reload();
};

document.querySelector<HTMLButtonElement>("#new-window")!.onclick = () => {
  // Any label that is not taken. src-tauri/capabilities/default.json lets the page do this.
  new WebviewWindow(`window-${Date.now()}`, { title: "EzSync: Tauri", width: 560, height: 640 });
};
