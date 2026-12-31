import type { Check } from "ez-demo/test";

const check: Check = async ({ page, rows, sees, click }) => {
  /** Waits until both devices show the same line, and it stays. */
  const both = async (line: string) => {
    for (let calm = 0, tries = 0; calm < 9; tries++) {
      const texts: string[] = [];
      for (const title of ["Laptop", "Phone"]) texts.push(...(await rows(title).allTextContents()));
      calm = texts.length === 2 && texts.every((text) => text === line) ? calm + 1 : 0;
      if (tries > 80) throw new Error(`Wanted "${line}" on both, got ${JSON.stringify(texts)}.`);
      await page.waitForTimeout(100);
    }
  };
  await both("Find Orion");
  await click("Edit on both");
  await sees("Rejected once, then settled");
  await both("Find Vega 1 (done)");
};
export default check;
