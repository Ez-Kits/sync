/**
 * Runs a command next to the test Worker of `tests-e2e`, for the mobile libraries' tests:
 *
 *   node tests-native/with-server.ts <folder> <command> [<argument>...]
 *
 * The command finds the server's sync route in EZSYNC_TEST_URL. Exits with the command's code.
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { startServer } from "./server.ts";

const [folder, command, ...args] = process.argv.slice(2);
if (!folder || !command) {
  throw new Error("usage: with-server.ts <folder> <command> [<argument>...]");
}
const cwd = resolve(folder);
const server = await startServer();
const child = spawn(command, args, {
  cwd,
  stdio: "inherit",
  env: { ...process.env, EZSYNC_TEST_URL: server.url.replace("http", "ws") },
});
process.exitCode = await new Promise<number>((done, fail) => {
  child.on("error", fail);
  child.on("exit", (code) => done(code ?? 1));
}).finally(server.stop);
