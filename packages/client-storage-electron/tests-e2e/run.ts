import { spawnSync } from "node:child_process";
import { join } from "node:path";
import electron from "electron";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { build, type PluginOption } from "vite-plus";

// Builds the test page, then runs main.ts in Electron. On Linux without a display, start it
// with `xvfb-run`.

const root = import.meta.dirname;

await build({
  configFile: false,
  root: join(root, "app"),
  logLevel: "warn",
  // Typed for Vite's own plugins, which Vite+ runs.
  plugins: [svelte({ configFile: false }) as PluginOption],
  build: { outDir: join(root, "dist"), emptyOutDir: true, target: "esnext" },
});

const { status, error } = spawnSync(
  // Outside Electron, the package's export is the path of its binary.
  electron as unknown as string,
  // CI runners on Linux do not let Chromium's sandbox helper start.
  [
    ...(process.env.CI && process.platform === "linux" ? ["--no-sandbox"] : []),
    join(root, "main.ts"),
  ],
  { stdio: "inherit" },
);
if (error) throw error;
process.exit(status ?? 1);
