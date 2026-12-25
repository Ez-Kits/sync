import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite-plus";
import { definePackageConfig } from "../../../vite.package";

const root = fileURLToPath(new URL("..", import.meta.url));

// A TypeScript client and the native Rust client syncing through the real object under
// `wrangler dev`. Needs cargo; run with `vp run test:native` in this package.
export default mergeConfig(definePackageConfig({ tests: ["tests-native/**/*.test.ts"] }), {
  root,
  test: {
    name: "@ez-kits/sync-durable-object (native)",
    testTimeout: 300_000,
    hookTimeout: 120_000,
  },
});
