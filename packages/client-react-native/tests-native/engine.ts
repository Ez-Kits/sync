/** Stands in for the native module, with the real engine in a process of its own. */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const root = resolve(import.meta.dirname, "../../..");
const folder = mkdtempSync(join(tmpdir(), "ezsync-"));

export const engine: ChildProcess = (() => {
  const example = ["--package", "ezsync-mobile", "--example", "bridge_stdio"];
  execFileSync("cargo", ["build", ...example], { cwd: root, stdio: "inherit" });
  return spawn(join(root, "target/debug/examples/bridge_stdio"), [folder], {
    stdio: ["pipe", "pipe", "inherit"],
  });
})();

export function stopEngine(): void {
  engine.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  engine.stdin!.end();
}

export const nativeModule = {
  onMessage: (listener: (message: string) => void) => {
    createInterface({ input: engine.stdout! }).on("line", listener);
  },
  send: (message: string) => {
    engine.stdin!.write(`${message}\n`);
  },
};
