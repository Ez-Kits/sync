import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, open, reload }) => {
  const count = (wanted: number) =>
    frame.waitForFunction((number) => document.querySelectorAll("li").length === number, wanted);
  await frame.getByRole("button", { name: "Add" }).click();
  await count(1);
  await frame.getByRole("button", { name: "Add" }).click();
  await count(2);
  await reload("Reload the demo");
  await count(2);
  await open("React");
  await count(2);
  await frame.getByRole("button", { name: "Add" }).click();
  await count(3);
  await reload("Reload the demo");
  await count(3);
};
export default check;
