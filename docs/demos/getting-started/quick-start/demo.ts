import { defineDemo, make } from "ez-demo";

/** The body of the guide's index.html. */
function page() {
  const form = make("form", "row");
  form.id = "add";
  const input = make("input", "") as HTMLInputElement;
  input.name = "title";
  input.placeholder = "New todo";
  input.required = true;
  input.setAttribute("aria-label", "New todo");
  const button = make("button", "");
  button.textContent = "Add";
  form.append(input, button);
  const list = make("ul", "todos");
  list.id = "todos";
  return [form, list];
}

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "Todo list",
      hint: "Add a few todos, then reload. They are still there, saved in this browser.",
      async run(stage) {
        for (const part of page()) stage.add(part);
        await import("./step-6-use-it/src/main");
        stage.button("Reload the demo", () => location.reload());
      },
    },
  ],
});
