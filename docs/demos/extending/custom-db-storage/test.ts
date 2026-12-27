import type { Check } from "ez-demo/test";

const check: Check = async ({ click, rows }) => {
  await click("Add a todo");
  await click("Add a todo");
  await rows("app.db").nth(1).waitFor();
  await click("Close the app");
  await rows("app.db").first().waitFor({ state: "detached" });
  await click("Open the app");
  await rows("app.db").nth(1).waitFor();
};
export default check;
