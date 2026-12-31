import { defineDemo } from "ez-demo";

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "Todo list",
      hint: "Add a few todos, then reload. They are still there, saved in this browser.",
      async run(stage) {
        const { default: App } = await import("./step-6-use-it/src/App");
        stage.mount(App, "block");
        stage.button("Reload the demo", () => location.reload());
      },
    },
  ],
});
