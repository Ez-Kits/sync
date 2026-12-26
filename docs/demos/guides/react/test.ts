import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, open, sees, click, rows }) => {
  const items = frame.locator(".app > ul > li");
  await sees("syncing");
  await sees("This tab syncs");
  await click("Add");
  await items.waitFor();
  await rows("Server").waitFor();
  await sees("Synced");
  await click("Stop sync");
  await sees("stopped");
  await click("Add");
  await sees("1 changes waiting for signal");
  await click("Start sync");
  await sees("Synced");
  await click("Add on the server");
  await items.nth(2).waitFor();
  await frame.getByLabel("Search").fill("New todo");
  await items.nth(2).waitFor({ state: "detached" });
  if ((await items.count()) !== 2) throw new Error("The search found the wrong rows.");

  await open("First sync");
  await sees("Waiting for the first rows…");
  await click("Sync for the first time");
  await frame.locator(".mounted li").nth(3).waitFor();

  await open("One client per user");
  await click("Sign in as Ada");
  await click("Add for this user");
  await items.waitFor();
  await click("Sign out");
  await click("Sign in as Grace");
  await frame.getByRole("button", { name: "Add for this user" }).waitFor();
  if (await items.count()) throw new Error("Grace sees Ada's todos.");
  await click("Sign out");
  await click("Sign in as Ada");
  await items.waitFor();
};
export default check;
