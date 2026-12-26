import { definePackageConfig } from "../../vite.package";

export default definePackageConfig({
  entry: ["src/index.ts", "src/main.ts"],
  commonjsEntry: ["src/preload.ts"],
});
