import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, open, sees }) => {
  const run = () => frame.getByRole("button", { name: "Run it" }).click();
  await run();
  for (const line of ["create in todos", "update in todos", "create in settings", "delete in todos", "Write docs"])
    await sees(line);
  await open("Many at once");
  await run();
  await sees("set-2: 10 reps");
  await frame.locator("li", { hasText: "set-3" }).waitFor({ state: "detached" });
  await open("Transaction");
  await run();
  await sees("Session is done");
  await sees("Reached a chapter");
  await open("Two-part key");
  await sees("l1, 1: Egg");
  await run();
  await sees("Read Eggs, then deleted it");
  await frame.locator("li", { hasText: "l1, 1" }).waitFor({ state: "detached" });
  await sees("l1, 2: Milk");
};
export default check;
