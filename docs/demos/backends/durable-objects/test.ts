import type { Check } from "ez-demo/test";

const check: Check = async ({ open, sees, click, rows, page }) => {
  await rows("Phone").waitFor();
  await click("Add on the laptop");
  await rows("Phone").nth(1).waitFor();
  await click("Add on the phone");
  await rows("Laptop").nth(2).waitFor();
  await click("Delete the whole list");
  await rows("Phone").first().waitFor({ state: "detached" });
  await rows("Laptop").first().waitFor({ state: "detached" });

  await open("Refused write");
  await click("Add 600 letters");
  await sees("1 refused");
  await click("Add a short title");
  await rows("In the object").waitFor();
  await page.waitForTimeout(400);
  if ((await rows("In the object").count()) !== 1) throw new Error("The object took the long title.");

  await open("Preview and count");
  await click("Sync the new device");
  await sees("50 todos");
  await sees("1200 to download");
  await sees("1200 todos");
  await sees("Everything is here");
};
export default check;
