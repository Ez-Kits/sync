import { defineConfig } from "vite-plus";
import { syncApi } from "./server/api.ts";

export default defineConfig({
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
  plugins: [syncApi()],
});
