import { definePackageConfig } from "../../vite.package";

export default definePackageConfig({
  entry: { index: "src/index.ts", drizzle: "src/drizzle.ts" },
  // Metro only looks at `.js` files, not at `.mjs`.
  extension: "js",
  extraTests: ["tests/**/*.test.tsx"],
  environment: "jsdom",
  setupFiles: ["./tests/setup.ts"],
});
