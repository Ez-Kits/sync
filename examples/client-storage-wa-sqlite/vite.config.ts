import { defineConfig } from "vite-plus";

export default defineConfig({
  // Keep wa-sqlite out of pre-bundling, so it finds its .wasm files.
  optimizeDeps: { exclude: ["@journeyapps/wa-sqlite"] },
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
});
