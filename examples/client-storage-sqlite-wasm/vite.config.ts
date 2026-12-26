import { defineConfig } from "vite-plus";

export default defineConfig({
  // Keep the package out of pre-bundling, so it finds its .wasm file.
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
});
