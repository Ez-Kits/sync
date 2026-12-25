import { defineConfig } from "vite-plus";

// Not a project of the root config: these tests need the WASM build (./scripts/wasm-size.sh)
// and run in the `rust` CI job.
export default defineConfig({
  lint: { options: { typeAware: true, typeCheck: true } },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 30_000 },
});
