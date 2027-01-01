import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, type PluginOption } from "vite-plus";

export default defineConfig({
  // Typed for Vite's own plugins, which Vite+ runs.
  plugins: [svelte({ configFile: false }) as PluginOption],
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
});
