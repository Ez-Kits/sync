// Sets up a development machine after `vp install` (the root `postinstall` script): the Rust
// toolchain and tools the crates need, then the WASM core and the packages, so tests run right
// away. Each step is skipped when it is already done, so a later install is quick.
//
// Skipped in CI (which sets up its own tools) and when EZSYNC_SKIP_SETUP=1.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const WASM_BINDGEN_VERSION = "0.2.100";
const RUST_TARGET = "wasm32-unknown-unknown";
const RUST_COMPONENTS = ["rustfmt", "clippy", "llvm-tools-preview"];

const root = join(import.meta.dirname, "..");

if (process.env.CI || process.env.EZSYNC_SKIP_SETUP === "1") process.exit(0);

// Tools installed in this run land here; put them on PATH for the steps after.
const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
process.env.PATH = [cargoBin, join(root, "node_modules", ".bin"), process.env.PATH].join(delimiter);

const log = (message) => console.log(`\x1b[36m[ezsync setup]\x1b[0m ${message}`);

function fail(message) {
  console.error(`\x1b[31m[ezsync setup]\x1b[0m ${message}`);
  console.error(
    "Fix it and run `vp install` again, or skip this setup with EZSYNC_SKIP_SETUP=1 (see docs/contributing/development-flow.md).",
  );
  process.exit(1);
}

/** Run a command with its output shown; fail the setup when it fails. */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", cwd: root, ...options });
  if (result.status !== 0) fail(`\`${[command, ...args].join(" ")}\` failed.`);
}

/** A command's output, or undefined when it cannot run. */
function output(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout : undefined;
}

// 1. rustup, with the stable toolchain.
if (output("rustup", ["--version"]) === undefined) {
  if (process.platform === "win32") {
    fail("Rust is not installed. Install it from https://rustup.rs, then run `vp install` again.");
  }
  log("Installing Rust with rustup (https://rustup.rs)...");
  run("bash", [
    "-c",
    "set -o pipefail; curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal",
  ]);
}

// 2. The WASM target and the components the checks use.
const targets = output("rustup", ["target", "list", "--installed"]) ?? "";
if (!targets.split("\n").includes(RUST_TARGET)) {
  log(`Adding the ${RUST_TARGET} target...`);
  run("rustup", ["target", "add", RUST_TARGET]);
}
const components = output("rustup", ["component", "list", "--installed"]) ?? "";
const missing = RUST_COMPONENTS.filter(
  (name) => !components.split("\n").some((line) => line.startsWith(name)),
);
if (missing.length > 0) {
  log(`Adding ${missing.join(", ")}...`);
  run("rustup", ["component", "add", ...missing]);
}

// 3. wasm-bindgen-cli, at the exact version of the wasm-bindgen crate.
if (!output("wasm-bindgen", ["--version"])?.includes(WASM_BINDGEN_VERSION)) {
  log(`Installing wasm-bindgen-cli ${WASM_BINDGEN_VERSION} (takes a few minutes once)...`);
  run("cargo", [
    "install",
    "wasm-bindgen-cli",
    "--version",
    WASM_BINDGEN_VERSION,
    "--locked",
    "--force",
  ]);
}

// 4. cargo-llvm-cov, for the Rust coverage check.
if (output("cargo", ["llvm-cov", "--version"]) === undefined) {
  log("Installing cargo-llvm-cov (takes a few minutes once)...");
  run("cargo", ["install", "cargo-llvm-cov", "--locked"]);
}

// wasm-opt comes from the binaryen devDependency (node_modules/.bin), so nothing to install.
if (!existsSync(join(root, "node_modules", ".bin", "wasm-opt"))) {
  fail("wasm-opt is missing from node_modules/.bin; the binaryen devDependency did not install.");
}

// 5. The WASM core, which every TypeScript test loads.
log("Building the WASM core...");
run("bash", [join("scripts", "build-wasm.sh")]);

// 6. The packages: they import each other through dist.
log("Building the packages...");
run("vp", ["run", "--filter", "./packages/*", "build"], { shell: process.platform === "win32" });

log("Ready. Run `vp check` and `vp test`.");
