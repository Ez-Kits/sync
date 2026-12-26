import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, open, sees }) => {
  const click = (name: string) => frame.getByRole("button", { name, exact: true }).click();
  await click("Add milk");
  await sees("Buy milk");
  await click("Finish the first one");
  await sees("Buy milk (done)");

  await open("With Drizzle");
  await click("Add milk");
  await click("Add a todo");
  await sees("2 in all");
  const pane = (title: string) => frame.locator(".pane", { has: frame.getByRole("heading", { name: title, exact: true }) }).locator("li");
  await pane("Open").nth(1).waitFor();
  if ((await pane("Open, with milk").count()) !== 1) throw new Error("The milk query found the wrong rows.");
  await click("Finish the first one");
  await pane("Open").nth(1).waitFor({ state: "detached" });

  await open("Read once");
  await click("Add milk");
  await click("Read");
  await sees("One: Buy milk");
  await sees("getMany: 1");
  await sees("query: 1");

  await open("Listen to changes");
  await click("Add milk");
  await sees(/^create \{.*Buy milk/);
  await sees("create");
};
export default check;
