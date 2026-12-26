import { defineConfig } from "vite-plus";

export default defineConfig({
  // Keep PGlite out of pre-bundling, so it finds its .wasm and data files.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
});
