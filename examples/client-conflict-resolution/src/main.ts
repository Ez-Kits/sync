import { desc, eq } from "drizzle-orm";
import { todos, type Todo } from "./db/schema.ts";
import { device } from "./db/storage.ts";
import { client, conflicts, policy, policyNames, type PolicyName } from "./sync.ts";

type Filter = "all" | "active" | "done";

const list = document.querySelector<HTMLUListElement>("#todos")!;
const form = document.querySelector<HTMLFormElement>("#new-todo")!;
let unsubscribe: (() => void) | undefined;

/** A live query re-runs whenever `todos` changes, in this tab or any other. */
function show(filter: Filter) {
  unsubscribe?.();
  unsubscribe = client.liveQuery({
    collections: ["todos"],
    // A plain Drizzle query: filter and sort in SQL.
    query: (db) => {
      const select = db.select().from(todos);
      const filtered =
        filter === "all" ? select : select.where(eq(todos.completed, filter === "done"));
      return filtered.orderBy(desc(todos.updatedAt));
    },
    onData: render,
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>("#filters button")) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  }
}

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
      // Writes always go through client.collections, so EzSync records them.
      checkbox.onchange = () =>
        client.collections.todos.update({
          id: todo.id,
          completed: checkbox.checked,
          updatedAt: Date.now(),
        });
      // Edit the title in place: two devices renaming the same todo offline is a conflict.
      const title = Object.assign(document.createElement("input"), { value: todo.title });
      title.setAttribute("aria-label", `Title of ${todo.title}`);
      title.onchange = () =>
        client.collections.todos.update({ id: todo.id, title: title.value, updatedAt: Date.now() });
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

for (const button of document.querySelectorAll<HTMLButtonElement>("#filters button")) {
  button.onclick = () => show(button.dataset.filter as Filter);
}
show("all");

// --- Sync status --------------------------------------------------------------------------

document.querySelector("#device")!.textContent = device;

const pending = document.querySelector<HTMLSpanElement>("#pending")!;
// Writes wait in the outbox until the backend accepts them, offline included.
client.subscribePendingWrites(({ total }) => {
  pending.textContent = total === 0 ? "All writes synced." : `${total} write(s) waiting to sync.`;
});

const toggle = document.querySelector<HTMLButtonElement>("#toggle-sync")!;
let syncing = true;
toggle.onclick = () => {
  syncing = !syncing;
  // stopSync pauses pull and push; local reads and writes keep working.
  if (syncing) client.startSync();
  else client.stopSync();
  toggle.textContent = syncing ? "Go offline" : "Go online";
};

// --- Conflicts ----------------------------------------------------------------------------

const picker = document.querySelector<HTMLSelectElement>("#policy")!;
picker.value = policy;
picker.onchange = () => {
  // The policy is given to createSyncClient, so a new one takes a reload.
  localStorage.setItem(`policy-${device}`, picker.value as PolicyName);
  location.reload();
};

const conflictList = document.querySelector<HTMLOListElement>("#conflicts")!;
conflicts.subscribe((entries) => {
  conflictList.replaceChildren(
    ...entries.map((entry) =>
      Object.assign(document.createElement("li"), {
        textContent: `${policyNames[entry.policy]}: local ${entry.local}, remote ${entry.remote}, kept ${entry.decision}`,
      }),
    ),
  );
});
