import type { Check } from "ez-demo/test";

const check: Check = async ({ frame, open, sees }) => {
  await sees("Version 2");
  await sees("projectId, TEXT");
  await open("Run them again");
  await sees("No table yet");
  const run = frame.getByRole("button", { name: "Run the migrations" });
  await run.click();
  await sees("Ran once");
  await sees("projectId, TEXT");
  await run.click();
  await sees("Ran 2 times");
  await sees("Version 2");
};
export default check;
