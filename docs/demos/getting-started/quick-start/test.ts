import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, reload }) => {
  const count = (wanted: number, selector = "li") =>
    frame.waitForFunction(
      ([number, one]) => document.querySelectorAll(one as string).length === number,
      [wanted, selector] as const,
    );
  const add = async (title: string) => {
    await frame.getByLabel("New todo").fill(title);
    await frame.getByRole("button", { name: "Add" }).click();
  };
  await add("<b>Buy milk</b>");
  await count(1);
  await count(0, "li b"); // text, not HTML
  await add("Buy bread");
  await count(2);
  await frame.getByRole("checkbox").first().click();
  await count(1, "li input:checked");
  await reload("Reload the demo");
  await count(2);
  await count(1, "li input:checked");
  await frame.getByRole("button", { name: "Delete" }).first().click();
  await count(1);
};
export default check;
