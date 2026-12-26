import type { Check } from "ez-demo/test";

const check: Check = async ({ open, sees, click, rows }) => {
  await click("Add here");
  await rows("Server").waitFor();
  await click("Add on the server");
  await rows("This device").nth(1).waitFor();
  await open("A fake for tests");
  await click("Run it");
  await sees("create in todos");
  await sees("Remote (done)");
  if ((await rows("This device").count()) !== 2) throw new Error("Wanted the todo A and the remote one.");
};
export default check;
