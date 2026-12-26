/** Enough of Vitest to run a guide's test in the page. */
type Test = { name: string; run: () => unknown };
const tests: Test[] = [];
const after: (() => unknown)[] = [];

export const test = (name: string, run: () => unknown) => void tests.push({ name, run });
export const afterEach = (run: () => unknown) => void after.push(run);
export const expect = (value: unknown[]) => ({
  toHaveLength(length: number) {
    if (value.length !== length) throw new Error(`Expected ${length}, got ${value.length}.`);
  },
});

export async function runTests() {
  const results: { name: string; error?: unknown }[] = [];
  for (const { name, run } of tests) {
    let error: unknown;
    try {
      await run();
    } catch (caught) {
      error = caught;
    }
    for (const clean of after) await clean();
    results.push({ name, error });
  }
  return results;
}
