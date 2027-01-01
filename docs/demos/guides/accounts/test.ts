import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, click, rows, page }) => {
  const todos = rows("Todos");
  const ready = () => frame.getByRole("button", { name: "Add a todo" }).waitFor();
  const none = async (why: string) => {
    await page.waitForTimeout(500);
    if (await todos.count()) throw new Error(why);
  };
  await click("Sign in as Ada");
  await ready();
  await click("Add a todo");
  await todos.waitFor();
  await click("Sign out");
  await click("Sign in as Grace");
  await ready();
  await none("Grace sees Ada's todo.");
  await click("Sign out");
  await click("Sign in as Ada");
  await todos.waitFor();
  await click("Delete my data and sign out");
  await frame.getByRole("button", { name: "Sign in as Ada" }).waitFor();
  await none("The todo is still on the screen.");
};
export default check;
