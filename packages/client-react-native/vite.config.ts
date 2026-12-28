import { definePackageConfig } from "../../vite.package";

export default definePackageConfig({
  // Metro only looks at `.js` files, not at `.mjs`.
  extension: "js",
  extraTests: ["tests/**/*.test.tsx"],
  environment: "jsdom",
  setupFiles: ["./tests/setup.ts"],
});
