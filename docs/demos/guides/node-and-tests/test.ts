import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, open, sees }) => {
  await frame.getByRole("button", { name: "Run the test" }).click();
  await sees("Passed: inserts a todo");
  await open("Without a worker");
  await frame.getByRole("button", { name: "Insert and count" }).click();
  await sees("1 row");
};
export default check;
