import type { Check } from "ez-demo/test";
import { firebaseCheck } from "../../firebase-test.ts";

const check: Check = async (tools) => {
  await firebaseCheck("Realtime Database", ["Smallest setup", "Only what changed"])(tools);
  await tools.open("Rows first");
  await tools.click("Sync for the first time");
  await tools.sees("50 todos");
  await tools.sees("60 to expect");
  await tools.sees("60 todos");
  await tools.sees("Everything is here");
};
export default check;
