import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, open, reload }) => {
  for (const engine of ["sql.js", "SQLite WASM", "wa-sqlite", "PGlite"]) {
    await open(engine);
    await frame.locator("[data-open]").waitFor();
    if (await frame.locator("li:not(.empty)").count()) throw new Error(`${engine} started with rows.`);
    await frame.getByRole("button", { name: "Add a todo" }).click();
    await frame.locator("li:not(.empty)").waitFor();
    await reload("Reload the demo");
    await frame.locator("[data-open]").waitFor();
    await frame.locator("li:not(.empty)").waitFor();
  }
};
export default check;
