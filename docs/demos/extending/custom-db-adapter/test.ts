import type { Check } from "ez-demo/test";

const check: Check = async ({ click, rows, sees }) => {
  await rows("Open todos").getByText("Hello").waitFor();
  await click("Add a todo");
  await rows("Open todos").nth(1).waitFor();
  await click("Finish one");
  await rows("Open todos").nth(1).waitFor({ state: "detached" });
  await rows("The table itself").getByText(", 1").waitFor();
  await click("Insert, then fail");
  await sees("Rolled back: Stop here");
  if ((await rows("The table itself").count()) !== 2) throw new Error("The failed write was saved.");
};
export default check;
