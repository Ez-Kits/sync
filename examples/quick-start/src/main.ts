import { type Todo, todos } from "./db/schema";
import { client } from "./sync";

const list = document.querySelector("#todos")!;
const form = document.querySelector<HTMLFormElement>("#add")!;

// Show the list, and keep it up to date.
client.liveQuery({
  collections: ["todos"], // run again when these change
  query: (db) => db.select().from(todos).orderBy(todos.title),
  onData: (rows) => list.replaceChildren(...rows.map(toItem)),
  onError: (error) => console.error("Could not read the todos", error),
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = String(new FormData(form).get("title"));
  form.reset();
  await client.collections.todos.insert({
    id: crypto.randomUUID(),
    title,
    completed: false,
    updatedAt: Date.now(),
  });
});

function toItem(todo: Todo) {
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = todo.completed;
  checkbox.addEventListener("change", () =>
    // Only the fields you pass change.
    client.collections.todos.update({
      id: todo.id,
      completed: checkbox.checked,
      updatedAt: Date.now(),
    }),
  );

  const remove = document.createElement("button");
  remove.textContent = "Delete";
  remove.addEventListener("click", () => client.collections.todos.delete(todo.id));

  const label = document.createElement("label");
  label.append(checkbox, todo.title); // as text, so a title cannot add HTML
  const item = document.createElement("li");
  item.append(label, " ", remove);
  return item;
}
