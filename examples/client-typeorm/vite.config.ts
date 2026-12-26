import { defineConfig } from "vite-plus";

export default defineConfig({
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
});
