import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { build } from "vite-plus";

// Builds the test page, then runs crates/tauri-plugin-ezsync/e2e, the Tauri app that opens it
// and holds the tests. On Linux without a display, start it with `xvfb-run`.

const root = import.meta.dirname;

await build({
  configFile: false,
  root: join(root, "app"),
  logLevel: "warn",
  build: { outDir: join(root, "dist"), emptyOutDir: true, target: "esnext" },
});

const manifest = join(root, "../../../crates/tauri-plugin-ezsync/e2e/Cargo.toml");
const { status, error } = spawnSync(
  "cargo",
  ["run", "--manifest-path", manifest, "--features", "tauri/custom-protocol"],
  { stdio: "inherit" },
);
if (error) throw error;
process.exit(status ?? 1);
