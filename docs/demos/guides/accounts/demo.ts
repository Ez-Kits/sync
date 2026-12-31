import { defineDemo, pretend } from "ez-demo";
import { signInAs } from "firebase/auth";
import { showDevice } from "~/sides";
import { newTodo } from "~/todos";
import { deleteLocalData } from "./delete-the-data-on-sign-out/src/example";
import followSignIn from "./follow-the-sign-in/src/example";
import type { UserClient } from "./one-client-for-each-user/src/session";

export default defineDemo({
  fresh: true,
  tabs: [
    {
      title: "Two users",
      hint: "Add a todo as Ada and sign out. Grace does not see it, and it is there when Ada comes back.",
      async run(stage) {
        const signIn = stage.row();
        stage.button("Sign in as Ada", () => signInAs("ada"), signIn);
        stage.button("Sign in as Grace", () => signInAs("grace"), signIn);
        const app = stage.row();
        let client: UserClient | undefined;
        stage.button("Add a todo", () => client!.collections.todos.insert(newTodo()), app);
        stage.button("Sign out", () => signInAs(null), app);
        stage.button(
          "Delete my data and sign out",
          async () => {
            if (await deleteLocalData(client!)) signInAs(null);
          },
          app,
        );
        const screen = stage.list("Todos", "Nobody is signed in");
        const show = (opened?: UserClient) => {
          client = opened;
          signIn.style.display = opened ? "none" : "";
          app.style.display = opened ? "" : "none";
          screen.show([]);
          opened?.liveQuery({
            collections: ["todos"],
            query: () => opened.collections.todos.getMany(),
            onData: (rows) => {
              if (client === opened) screen.show(rows.map((row) => row.title));
            },
          });
        };
        pretend({ showTodos: show, showSignIn: () => show() });
        await followSignIn();
      },
    },
  ],
});
