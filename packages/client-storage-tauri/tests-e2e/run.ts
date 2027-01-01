import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { build, type PluginOption } from "vite-plus";

// Builds the test page, then runs src-tauri, the Tauri app that opens it and holds the tests. On Linux without a display, start it with `xvfb-run`.

const root = import.meta.dirname;

await build({
  configFile: false,
  root: join(root, "app"),
  logLevel: "warn",
  // Typed for Vite's own plugins, which Vite+ runs.
  plugins: [svelte({ configFile: false }) as PluginOption],
  build: { outDir: join(root, "dist"), emptyOutDir: true, target: "esnext" },
});

const manifest = join(root, "src-tauri/Cargo.toml");
const { status, error } = spawnSync(
  "cargo",
  ["run", "--manifest-path", manifest, "--features", "tauri/custom-protocol"],
  { stdio: "inherit" },
);
if (error) throw error;
process.exit(status ?? 1);
