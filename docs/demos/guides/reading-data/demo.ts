import { createSyncClient } from "@ez-kits/sync-client-core";
import { defineDemo, pretend, type Stage } from "ez-demo";
import { lines, newTodo, type Todo } from "~/todos";
import subscribe from "./listen-to-changes-without-querying/src/example";
import liveQueries from "./live-queries/src/example";
import { openAdapter, todosCollection } from "./shared/src/setup";
import simpleReads from "./simple-reads/src/example";
import ownComparison from "./unchanged-results/src/example";
import withDrizzle from "./with-drizzle/src/example";

function openClient() {
  const client = createSyncClient({ collections: [todosCollection], dbAdapter: openAdapter() });
  pretend({ client });
  return client;
}

/** Buttons that change the data, so that there is something to read. */
function writeButtons(stage: Stage, client: ReturnType<typeof openClient>) {
  const row = stage.row();
  const { todos } = client.collections;
  stage.button("Add a todo", () => todos.insert(newTodo()), row);
  stage.button("Add milk", () => todos.insert(newTodo("Buy milk")), row);
  stage.button(
    "Finish the first one",
    async () => {
      const open = (await todos.getMany()).find((todo) => !todo.completed);
      if (open) await todos.update({ id: open.id, completed: true, updatedAt: Date.now() });
    },
    row,
  );
}

export default defineDemo({
  tabs: [
    {
      title: "Live query",
      hint: "Change the data. The guide's query runs again by itself.",
      async run(stage) {
        const client = openClient();
        writeButtons(stage, client);
        const list = stage.list("Todos");
        pretend({
          render: (rows: Todo[]) => list.show(lines(rows)),
          showError: (error: Error) => stage.say(error.message),
        });
        const { stop } = (await liveQueries()) as { stop?: () => void };
        stop?.();
        // The guide stops its query at the end. The next one keeps running.
        await ownComparison();
      },
    },
    {
      title: "With Drizzle",
      hint: "One query finds open todos with milk, one all open todos, and one counts.",
      async run(stage) {
        const client = openClient();
        writeButtons(stage, client);
        const panes = [stage.list("Open, with milk"), stage.list("Open")];
        const count = stage.list("Count");
        // The guide calls render from two queries. Tell them apart by order.
        let made = 0;
        const { liveQuery } = client;
        client.liveQuery = ((options: { onData: (rows: Todo[]) => void }) => {
          const pane = panes[made++];
          return liveQuery.call(client, {
            ...options,
            ...(pane ? { onData: (rows: Todo[]) => pane.show(lines(rows)) } : {}),
          } as never);
        }) as typeof liveQuery;
        pretend({ render() {}, showCount: (total: number) => count.show([`${total} in all`]) });
        await withDrizzle();
      },
    },
    {
      title: "Read once",
      hint: "Reads one record, then all of them, and shows what came back.",
      async run(stage) {
        const client = openClient();
        const list = stage.list("What the guide's code read");
        writeButtons(stage, client);
        stage.button("Read", async () => {
          const [first] = await client.collections.todos.getMany();
          if (!first) return stage.say("Add a todo first");
          pretend({ id: first.id });
          const { todo, all, open } = await simpleReads();
          list.show([`One: ${todo.title}`, `getMany: ${all.length}`, `query: ${open.length}`]);
        });
      },
    },
    {
      title: "Listen to changes",
      hint: "Nothing is queried here. The console shows what changed.",
      async run(stage) {
        const client = openClient();
        writeButtons(stage, client);
        stage.console();
        const local = stage.list("Written here");
        pretend({
          onLocal: (events: { type: string }[]) => local.log(events.map((event) => event.type).join(", ")),
          onRemote() {},
        });
        await subscribe();
      },
    },
  ],
});
