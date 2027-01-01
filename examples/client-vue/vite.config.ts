import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [vue()],
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
});
