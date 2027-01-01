import { definePackageConfig } from "../../vite.package";

export default definePackageConfig({
  entry: { index: "src/index.ts", bindings: "src/bindings/index.ts" },
  coverageExclude: ["src/utilities-types.ts"],
});
