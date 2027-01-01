import { svelte } from "@sveltejs/vite-plugin-svelte";
import type { PluginOption } from "vite-plus";
import { definePackageConfig } from "../../vite.package";

// `svelte-package` builds this package, because an app compiles its Svelte files itself.
export default definePackageConfig({
  environment: "jsdom",
  plugins: [
    // Typed for Vite's own plugins, which Vite+ runs.
    svelte({ configFile: false }) as PluginOption,
    // In Node, Svelte resolves to its server build, which renders once.
    { name: "svelte-browser-build", config: () => ({ resolve: { conditions: ["browser"] } }) },
  ],
});
