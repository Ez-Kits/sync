import type { Check } from "ez-demo/test";

const check: Check = async ({ open, sees, click, rows, page }) => {
  await click("Add Spam");
  await sees("Some changes could not be saved to the server.");
  await sees("1 rejected");
  await click("Add a todo");
  await rows("Server").waitFor();
  if (await rows("Server").getByText("Spam").count()) throw new Error("The server took Spam.");

  await open("Signed out");
  await click("Add a todo");
  await sees("1 rejected");
  await click("Sign in");
  await rows("Server").waitFor();
  await rows("Outbox").first().waitFor({ state: "detached" });

  await open("Discard");
  await click("Add Spam");
  await rows("This device").waitFor();
  await page.waitForTimeout(900);
  await rows("Outbox").first().waitFor({ state: "detached" });
  if (await rows("Server").count()) throw new Error("The server took Spam.");
};
export default check;
