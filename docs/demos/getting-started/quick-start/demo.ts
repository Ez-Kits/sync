import { defineDemo, make, pretend } from "ez-demo";

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "TypeScript",
      hint: "Add a few todos, then reload. They are still there, saved in this browser.",
      async run(stage) {
        const add = stage.button("Add", () => {});
        add.id = "add";
        stage.add(make("ul", "todos")).id = "app";
        await import("./step-6-use-it/src/main");
        stage.button("Reload the demo", () => location.reload());
      },
    },
    {
      title: "React",
      hint: "The same database, now in a React app. Add a few todos, then reload.",
      async run(stage) {
        const { todosCollection, dbAdapter } = await import(
          "./step-5-collections-db-adapter-and-sync-client/src/sync"
        );
        pretend({ todosCollection, dbAdapter });
        const { App } = await import("./using-react-instead/src/App");
        stage.mount(App, "block");
        stage.button("Reload the demo", () => location.reload());
      },
    },
  ],
});
