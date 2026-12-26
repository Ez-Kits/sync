import type { Check } from "ez-demo/test";

/** Drives both tabs of a Firebase demo. */
export const firebaseCheck =
  (name: string, tabs: string[]): Check =>
  async ({ open, sees, click, rows }) => {
    for (const tab of tabs) {
      await open(tab);
      await click("Add here");
      await rows(name).waitFor();
      await click(`Add in ${name}`);
      await rows("This device").nth(1).waitFor();
      await click("Delete one");
      await rows("This device").nth(1).waitFor({ state: "detached" });
      await sees(/, deleted$/);
      await click("Finish one");
      await rows(name).getByText("(done)").waitFor();
      if ((await rows(name).count()) !== 2) throw new Error("A deleted todo has to stay as a tombstone.");
    }
  };
