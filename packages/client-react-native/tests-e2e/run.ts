import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

// Installs this package in a copy of the example app, as an app would, and runs `checks.ts` in it:
//
//   node tests-e2e/run.ts android    on the running emulator
//   node tests-e2e/run.ts ios        in the booted simulator
//
// Build the engine first: `./gradlew publishToMavenLocal` in crates/ezsync-mobile/android, or
// `./build.sh release` in crates/ezsync-mobile/swift.

const platform = process.argv[2];
if (platform !== "android" && platform !== "ios") throw new Error("Run on: android or ios?");

const root = join(import.meta.dirname, "../../..");
const appId = "org.ezkits.example.reactnative";
const app = join(mkdtempSync(join(tmpdir(), "ezsync-")), "app");

function run(cwd: string, command: string, ...args: string[]): void {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, {
    cwd,
    stdio: "inherit",
    env: {
      ...process.env,
      CI: "1",
      EXPO_NO_TELEMETRY: "1",
      EZSYNC_SWIFT_PACKAGE: join(root, "crates/ezsync-mobile/swift"),
    },
  });
}

/** Starts a command that prints the app's log, and waits for the result in it. */
async function result(command: string, ...args: string[]): Promise<string> {
  const log = spawn(command, args, { stdio: ["ignore", "pipe", "inherit"] });
  const timer = setTimeout(() => log.kill(), 180_000);
  try {
    for await (const line of createInterface(log.stdout)) {
      console.log(line);
      const found = /EZSYNC CHECKS (PASSED|FAILED.*)|(FATAL EXCEPTION.*)/.exec(line);
      if (found) return found[1] ?? found[2];
    }
    return "no result";
  } finally {
    clearTimeout(timer);
    log.kill();
  }
}

// The example, with the checks in it.
cpSync(join(root, "examples/react-native"), app, {
  recursive: true,
  filter: (file) => !["node_modules", ".expo", "android", "ios"].includes(basename(file)),
});
renameSync(join(app, "App.tsx"), join(app, "Todos.tsx"));
for (const file of ["App.tsx", "checks.ts"]) {
  const source = readFileSync(join(import.meta.dirname, file), "utf8");
  const packageName = "@ez-kits/sync-client-react-native";
  const imports = { "../src/index.ts": packageName, "../src/drizzle.ts": `${packageName}/drizzle` };
  writeFileSync(
    join(app, file),
    Object.entries(imports).reduce((text, [from, to]) => text.replaceAll(from, to), source),
  );
}

const packed = join(app, "packed");
run(join(import.meta.dirname, ".."), "vp", "pm", "pack", "--pack-destination", packed);
const [tarball] = readdirSync(packed);
// expo-sqlite is only for the checks of an app's own database.
run(
  app,
  "npm",
  "install",
  "--no-audit",
  "--no-fund",
  join(packed, tarball),
  "expo-sqlite@~58.0.20",
);
run(app, "npx", "tsc", "--noEmit");
if (process.argv.includes("--bundle-only")) {
  run(app, "npx", "expo", "export", "--platform", platform);
  process.exit();
}
run(app, "npx", "expo", "prebuild", "--platform", platform, "--no-install");

let outcome: string;
if (platform === "android") {
  const project = join(app, "android");
  appendFileSync(
    join(project, "build.gradle"),
    "\nallprojects { repositories { mavenLocal { content { includeGroup('org.ez-kits') } } } }\n",
  );
  run(project, "./gradlew", ":app:assembleRelease", "-PreactNativeArchitectures=x86_64");
  run(project, "adb", "install", "-r", "app/build/outputs/apk/release/app-release.apk");
  run(project, "adb", "logcat", "-c");
  run(project, "adb", "shell", "am", "start", "-W", "-n", `${appId}/.MainActivity`);
  outcome = await result("adb", "logcat", "ReactNativeJS:V", "AndroidRuntime:E", "*:S");
} else {
  const project = join(app, "ios");
  run(project, "pod", "install");
  run(
    project,
    "xcodebuild",
    "-workspace",
    "Todos.xcworkspace",
    "-scheme",
    "Todos",
    "-configuration",
    "Release",
    "-destination",
    "generic/platform=iOS Simulator",
    "-derivedDataPath",
    "build",
    "ARCHS=arm64",
    "ONLY_ACTIVE_ARCH=NO",
    "-quiet",
  );
  run(
    project,
    ...(["xcrun", "simctl", "install", "booted"] as const),
    "build/Build/Products/Release-iphonesimulator/Todos.app",
  );
  // The log has no history, so it starts before the app.
  const waiting = result(
    ...(["xcrun", "simctl", "spawn", "booted", "log", "stream"] as const),
    "--predicate",
    'subsystem == "com.facebook.react.log"',
  );
  await new Promise((resolve) => setTimeout(resolve, 5000));
  run(project, "xcrun", "simctl", "launch", "booted", appId);
  outcome = await waiting;
}

if (outcome !== "PASSED") {
  console.error(`The checks in ${app}: ${outcome}`);
  process.exit(1);
}
rmSync(join(app, ".."), { recursive: true });
console.log("The checks passed");
