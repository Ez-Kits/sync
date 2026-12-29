import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite-plus";
import { definePackageConfig } from "../../../vite.package";

const root = fileURLToPath(new URL("..", import.meta.url));

// The package on the real Rust engine, and the real Durable Object under `wrangler dev`. Needs
// cargo; run with `vp run test:native` in this package.
export default mergeConfig(definePackageConfig({ tests: ["tests-native/**/*.test.ts"] }), {
  root,
  test: {
    name: "@ez-kits/sync-client-react-native (native)",
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
