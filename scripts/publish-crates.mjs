// Publishes the crates of a Cargo workspace to crates.io, for the release workflow:
//
//   node scripts/publish-crates.mjs plan       what the release needs, before anything is published
//   node scripts/publish-crates.mjs publish    publishes, each crate after its dependencies
//
// Runs on the workspace in the current directory, and skips crates with `publish = false` and
// versions that are already on crates.io. A crate's first version uses an API token, because
// trusted publishing needs the crate to exist. Every later version uses trusted publishing.
//
// plan:    NEW_CRATE_TOKEN_SET "true" when the API token exists. Writes the `trusted` output,
//          "true" when a crate needs the trusted publishing token.
// publish: NEW_CRATE_TOKEN (API token) and TRUSTED_TOKEN (short-lived trusted publishing token).
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const USER_AGENT = "ezsync-release (https://github.com/Ez-Kits/sync)";

/** Whether a crates.io API path exists. Anything but a clear yes or no is an error. */
async function exists(path) {
  const response = await fetch(`https://crates.io/api/v1/crates/${path}`, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  await response.body?.cancel();
  if (response.ok) return true;
  if (response.status === 404) return false;
  throw new Error(`crates.io answered ${response.status} for ${path}. Rerun the job.`);
}

/** The workspace's publishable crates, dependencies before dependents. */
function publishableCrates() {
  const metadata = execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const crates = new Map(
    JSON.parse(metadata)
      // `publish` is null without limits, and an empty list for `publish = false`.
      .packages.filter((crate) => crate.publish?.length !== 0)
      .map((crate) => [crate.name, crate]),
  );
  const ordered = new Set();
  const visit = (crate) => {
    if (ordered.has(crate)) return;
    for (const { name, kind, req } of crate.dependencies) {
      // cargo drops dev-dependencies without a version when it publishes.
      if (crates.has(name) && !(kind === "dev" && req === "*")) visit(crates.get(name));
    }
    ordered.add(crate);
  };
  for (const crate of crates.values()) visit(crate);
  return [...ordered];
}

/** The crates whose version is not on crates.io yet, and whether each crate is new there. */
async function pendingCrates() {
  const pending = [];
  for (const { name, version } of publishableCrates()) {
    if (await exists(`${name}/${version}`)) {
      console.log(`::notice::${name}@${version} is already published, skipping`);
      continue;
    }
    pending.push({ name, version, isNew: !(await exists(name)) });
  }
  return pending;
}

async function plan() {
  const pending = await pendingCrates();
  for (const { name, version, isNew } of pending) {
    console.log(`${name}@${version}: ${isNew ? "new crate, API token" : "trusted publishing"}`);
  }
  const newCrates = pending.filter((crate) => crate.isNew).map((crate) => crate.name);
  if (newCrates.length > 0 && process.env.NEW_CRATE_TOKEN_SET !== "true") {
    throw new Error(
      `Not on crates.io yet: ${newCrates.join(", ")}. Add the CARGO_REGISTRY_TOKEN secret, a crates.io token with the publish-new scope, then rerun the job.`,
    );
  }
  const trusted = pending.some((crate) => !crate.isNew);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `trusted=${trusted}\n`);
}

async function publish() {
  const { NEW_CRATE_TOKEN, TRUSTED_TOKEN, ...env } = process.env;
  for (const { name, version, isNew } of await pendingCrates()) {
    const settings = `https://crates.io/crates/${name}/settings`;
    const token = isNew ? NEW_CRATE_TOKEN : TRUSTED_TOKEN;
    if (!token) throw new Error(`No token to publish ${name}@${version}. Rerun the job.`);
    try {
      execFileSync("cargo", ["publish", "-p", name], {
        stdio: "inherit",
        env: { ...env, CARGO_REGISTRY_TOKEN: token },
      });
    } catch {
      const hint = isNew
        ? "If crates.io refused the token, check that CARGO_REGISTRY_TOKEN has the publish-new scope."
        : `If crates.io refused the token, add the trusted publisher Ez-Kits/sync, release.yml at ${settings}.`;
      throw new Error(`Publishing ${name}@${version} failed. ${hint} Then rerun the job.`);
    }
    if (isNew) {
      console.log(
        `::warning::${name} is new on crates.io. Before its next release, add the trusted publisher Ez-Kits/sync, release.yml at ${settings}`,
      );
    }
  }
}

const command = { plan, publish }[process.argv[2]];
if (!command) {
  console.error("Usage: node scripts/publish-crates.mjs <plan|publish>");
  process.exit(1);
}
try {
  await command();
} catch (error) {
  console.log(`::error::${error.message}`);
  process.exit(1);
}
