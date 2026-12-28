/** The real Durable Object of `tests-e2e`, served by `wrangler dev`. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const packageDir = fileURLToPath(new URL("..", import.meta.url));

export async function startServer(): Promise<{ url: string; stop: () => void }> {
  const port = 8800 + Math.floor(Math.random() * 1000);
  const wrangler = spawn(
    "node_modules/.bin/wrangler",
    ["dev", "--config", "tests-e2e/wrangler.jsonc", "--port", String(port), "--ip", "127.0.0.1"],
    { cwd: packageDir, env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
  );
  let output = "";
  await new Promise<void>((ready, fail) => {
    const stopped = (reason: string) => {
      wrangler.kill();
      fail(new Error(`wrangler dev ${reason}:\n${output}`));
    };
    const timer = setTimeout(() => stopped("did not start in time"), 60_000);
    const read = (chunk: Buffer) => {
      output += chunk;
      if (output.includes("Ready on")) {
        clearTimeout(timer);
        ready();
      }
    };
    wrangler.stdout.on("data", read);
    wrangler.stderr.on("data", read);
    wrangler.on("exit", () => {
      clearTimeout(timer);
      stopped("ended");
    });
  });
  return { url: `http://127.0.0.1:${port}/sync`, stop: () => void wrangler.kill() };
}
