// Checks the git conventions of AGENTS.md from the git hooks in .vite-hooks:
//
//   node scripts/git-conventions.mjs branch            the current branch name (pre-commit)
//   node scripts/git-conventions.mjs commit-msg <file> the commit message in <file> (commit-msg)
//
// Exits 1 with an explanation when a rule is broken. Skip all hooks once with VP_GIT_HOOKS=0.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const BRANCH_TYPES = ["feature", "feat", "bugfix", "fix", "hotfix", "release", "chore", "refactor"];
const COMMIT_TYPES = [
  "feat",
  "fix",
  "refactor",
  "perf",
  "docs",
  "test",
  "build",
  "ci",
  "style",
  "chore",
  "revert",
];
/** Tool and vendor names that must not appear in branch names or commit messages. */
const BRANDS = /\b(claude|anthropic|codex|openai|chatgpt|copilot|gemini)\b/i;

/** The problems with a branch name; none when it follows the convention. */
export function branchProblems(branch) {
  const problems = [];
  if (branch === "main") {
    return ["Do not commit to main. Create a branch, e.g. `git switch -c fix/queue-ordering`."];
  }
  const match = /^([^/]+)\/(.+)$/.exec(branch);
  if (!match || !BRANCH_TYPES.includes(match[1])) {
    problems.push(`Start the name with a type and a slash: ${BRANCH_TYPES.join("/, ")}/.`);
  } else {
    const [, type, description] = match;
    // Dots only in release versions, e.g. release/v1.2.0.
    const word = type === "release" ? "[a-z0-9]+(?:[.-][a-z0-9]+)*" : "[a-z0-9]+(?:-[a-z0-9]+)*";
    if (!new RegExp(`^${word}$`).test(description)) {
      problems.push(
        type === "release"
          ? "Use lowercase a-z, 0-9, hyphens and dots after `release/`, with no leading, trailing or doubled separators."
          : "Use lowercase a-z, 0-9 and single hyphens after the type, with no leading or trailing hyphen.",
      );
    }
    // A hash looks like hex with both letters and digits, e.g. feature/sync-3f9a2c1.
    if (description.split(/[.-]/).some((part) => /^(?=.*\d)(?=.*[a-f])[0-9a-f]{6,}$/.test(part))) {
      problems.push("Remove the hash from the name; describe the change instead.");
    }
  }
  if (BRANDS.test(branch)) problems.push("Remove the tool or brand name from the branch name.");
  return problems;
}

/** The problems with a commit message; none when it follows the convention. */
export function commitProblems(message) {
  // Drop what git strips: comments, and everything under the scissors line of `commit -v`.
  const scissors = message.indexOf("# ------------------------ >8 ------------------------");
  const lines = (scissors === -1 ? message : message.slice(0, scissors))
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .map((line) => line.trimEnd());
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const subject = lines[0] ?? "";

  // Merges (e.g. main into a long-lived branch) and autosquash commits keep git's wording.
  if (/^(Merge |fixup! |squash! |amend! )/.test(subject)) return [];

  const problems = [];
  const match = /^([a-z]+)(\([a-z0-9-]+\))?(!)?: (.+)$/.exec(subject);
  if (!match) {
    problems.push(
      "Write `<type>[(scope)][!]: <description>`, e.g. `fix(client-core): keep queued writes in order`.",
    );
  } else {
    const [, type, , , description] = match;
    if (!COMMIT_TYPES.includes(type)) {
      problems.push(`Use one of these types: ${COMMIT_TYPES.join(", ")}.`);
    }
    // Code in backticks keeps its case, e.g. a type name such as `SyncClient`.
    const words = description.replace(/`[^`]*`/g, "");
    if (words !== words.toLowerCase()) {
      problems.push("Write the description in lowercase.");
    }
    if (description.endsWith(".")) problems.push("Drop the trailing period.");
  }
  if (lines.slice(1).some((line) => line !== "")) {
    problems.push("Use a one-line message: no body and no trailers (such as Co-authored-by).");
  }
  if (BRANDS.test(lines.join("\n"))) {
    problems.push("Remove the tool or brand name from the message.");
  }
  return problems;
}

function report(what, value, problems) {
  if (problems.length === 0) return;
  console.error(`\n✖ The ${what} does not follow the convention in AGENTS.md:\n\n    ${value}\n`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    "\nSee docs/contributing/development-flow.md. To skip the hooks once: VP_GIT_HOOKS=0 git commit ...\n",
  );
  process.exitCode = 1;
}

const [command, file] = process.argv.slice(2);
if (command === "branch") {
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  }).trim();
  // A detached HEAD (a rebase, a bisect) has no branch name to check.
  if (branch !== "HEAD") report("branch name", branch, branchProblems(branch));
} else if (command === "commit-msg" && file) {
  const message = readFileSync(file, "utf8");
  report("commit message", message.split("\n")[0], commitProblems(message));
} else if (command !== undefined) {
  console.error("Usage: git-conventions.mjs branch | commit-msg <file>");
  process.exitCode = 2;
}
