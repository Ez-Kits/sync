import type { Check } from "ez-demo/test";

const check: Check = async ({ open, sees, click, rows, page }) => {
  await sees("stopped");
  await click("Add here");
  await sees("1 changes waiting");
  if (await rows("Server").count()) throw new Error("A stopped client pushed.");
  await click("Start sync");
  await sees("syncing");
  await rows("Server").waitFor();
  await sees("Synced");
  await click("Add on the server");
  await rows("This device").nth(1).waitFor();
  await click("Stop sync");
  await sees("stopped");
  await click("Add on the server");
  await page.waitForTimeout(600);
  if ((await rows("This device").count()) !== 2) throw new Error("A stopped client pulled.");

  await open("First sync");
  await click("Sync for the first time");
  await sees("Opened /home");
  await rows("This device").nth(2).waitFor();

  await open("Wait for a push");
  await click("Add five and wait");
  await sees("All pushed");
  if ((await rows("Server").count()) !== 5) throw new Error("It said so too early.");

  await open("Delete the database");
  await click("Add here");
  await rows("This device").waitFor();
  await click("Delete it");
  await sees("Database deleted");
};
export default check;
