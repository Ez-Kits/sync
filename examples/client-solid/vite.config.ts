import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [solid()],
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
});
