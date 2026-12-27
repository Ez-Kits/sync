import { defineConfig } from "vite-plus";

// Builds the page. Electron runs the main process's TypeScript as it is.
export default defineConfig({
  root: "src/renderer",
  build: { outDir: "../../dist", emptyOutDir: true },
});
