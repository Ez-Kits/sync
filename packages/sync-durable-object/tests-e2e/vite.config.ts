import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { mergeConfig, type Plugin } from "vite-plus";
import { definePackageConfig } from "../../../vite.package";

const root = fileURLToPath(new URL("..", import.meta.url));
const core = fileURLToPath(new URL("../../client-core/wasm/ezsync_wasm_bg.wasm", import.meta.url));

/**
 * Workers compile no WebAssembly at run time, so the client's core comes in as a module
 * import (which the runtime compiles ahead) in place of the file URL it loads in browsers.
 */
const coreAsModule: Plugin = {
  name: "ezsync-core-as-module",
  transform(code, id) {
    const url = 'new URL("../wasm/ezsync_wasm_bg.wasm", import.meta.url)';
    if (!id.includes("/client-core/") || !code.includes(url)) return;
    return `import ezsyncCore from ${JSON.stringify(core)};\n${code.replace(url, "ezsyncCore")}`;
  },
};

// The client adapter and a real sync client against the real object, all in workerd.
export default mergeConfig(
  definePackageConfig({
    tests: ["tests-e2e/**/*.test.ts"],
    plugins: [
      coreAsModule,
      cloudflareTest({ wrangler: { configPath: `${root}tests-e2e/wrangler.jsonc` } }),
    ],
  }),
  { root, test: { name: "@ez-kits/sync-durable-object (e2e)" } },
);
