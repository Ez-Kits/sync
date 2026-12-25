import { afterEach, expect, test, vi } from "vite-plus/test";

const init = vi.hoisted(() => ({ fail: false }));

vi.mock("../wasm/ezsync_wasm.js", async (importOriginal) => {
  const core = await importOriginal<typeof import("../wasm/ezsync_wasm.js")>();
  return {
    ...core,
    default: vi.fn((options: unknown) =>
      init.fail ? Promise.reject(new Error("no module")) : core.default(options as never),
    ),
  };
});

afterEach(() => {
  init.fail = false;
});

test("the core is read from disk for file URLs and fetched by URL otherwise", async () => {
  const { wasmSource } = await import("../src/wasm");
  const bytes = new Uint8Array([1]);
  const fs = { readFileSync: vi.fn(() => bytes) };
  const file = new URL("file:///core.wasm");
  expect(wasmSource(file, fs)).toBe(bytes);
  expect(fs.readFileSync).toHaveBeenCalledExactlyOnceWith(file);
  const remote = new URL("https://example.test/core.wasm");
  expect(wasmSource(remote, fs)).toBe(remote);
  expect(wasmSource(file, null)).toBe(file);
});

test("node's fs is found only where the runtime offers it", async () => {
  const { builtinFs } = await import("../src/wasm");
  expect(builtinFs()).toHaveProperty("readFileSync");
  expect(builtinFs({})).toBeNull();
  expect(builtinFs({ process: {} })).toBeNull();
});

test("a failed load of the core is tried again", async () => {
  const { loadCore } = await import("../src/wasm");
  init.fail = true;
  await expect(loadCore()).rejects.toThrow("no module");
  init.fail = false;
  await expect(loadCore()).resolves.toBeUndefined();
  await expect(loadCore()).resolves.toBeUndefined();
});
