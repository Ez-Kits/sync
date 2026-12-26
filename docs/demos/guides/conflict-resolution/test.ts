import type { Check } from "ez-demo/test";

const check: Check = async ({ open, page, rows, sees, click }) => {
  /** Waits until both devices show the same line, and it stays. */
  const both = async (line: string, titles = ["This device", "The other device"]) => {
    for (let calm = 0, tries = 0; calm < 9; tries++) {
      const texts: string[] = [];
      for (const title of titles) texts.push(...(await rows(title).allTextContents()));
      calm = texts.length === 2 && texts.every((text) => text === line) ? calm + 1 : 0;
      if (tries > 80) throw new Error(`Wanted "${line}" on both, got ${JSON.stringify(texts)}.`);
      await page.waitForTimeout(100);
    }
  };
  await both("Find Orion");
  await click("This device is last");
  await both("Find Vega");
  await click("The other device is last");
  await both("Find Lyra");

  await open("Merge fields");
  await both("Find Orion");
  await click("Edit on both");
  await both("Find Orion and its nebula (done)");

  await open("Your own resolver");
  await both("Find Orion");
  await click("Finish it here, rename it there");
  await both("Find Lyra (done)");
  await click("Rename it on both");
  await both("Find Lyra");

  await open("Revisions");
  await both("Find Orion", ["Laptop", "Phone"]);
  await click("Edit on both");
  await sees("Refused once, then settled");
  await both("Find Vega 1 (done)", ["Laptop", "Phone"]);
};
export default check;
