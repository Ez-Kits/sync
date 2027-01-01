# Development flow

This guide takes you from a fresh clone to a merged pull request. Read [CONTRIBUTING.md](../CONTRIBUTING.md) first for the rules every change follows.

```mermaid
flowchart LR
  A[Issue] --> B[Branch from main]
  B --> C[Code + tests]
  C --> D[Local checks]
  D --> E[Pull request]
  E --> F{CI green and<br/>review approved?}
  F -- no --> C
  F -- yes --> G[Squash-merge to main]
  G --> H[Release PR<br/>see release flow]
```

## 1. Set up your machine

Install two things yourself:

- **Node.js 24.11 or newer**, with your Node version manager.
- **[Vite+](https://viteplus.dev) (`vp`)**, which brings pnpm, the build, lint, format and test tools. See the Vite+ guide.

Everything else is installed by `vp install` (next step).

## 2. Clone and install

```bash
git clone https://github.com/Ez-Kits/sync.git
cd sync
vp install                # dependencies, Rust tools, the WASM core and every package
vp check && vp test       # everything should pass before you change anything
```

`vp install` runs `scripts/setup-dev.mjs` after the dependencies are in. It skips every step that is already done, so later installs stay quick:

| Step                       | What it does                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust                       | installs [rustup](https://rustup.rs) and the stable toolchain if `rustup` is missing (macOS and Linux; on Windows install it yourself first) |
| Rust target and components | `wasm32-unknown-unknown`, `rustfmt`, `clippy`, `llvm-tools-preview`                                                                          |
| `wasm-bindgen-cli` 0.2.100 | `cargo install`, matching the `wasm-bindgen` crate exactly; takes a few minutes the first time                                               |
| `cargo-llvm-cov`           | `cargo install`, for the Rust coverage check; takes a few minutes the first time                                                             |
| `wasm-opt`                 | nothing to install: it comes from the `binaryen` devDependency in `node_modules/.bin`                                                        |
| WASM core                  | `./scripts/build-wasm.sh`, into `packages/client-core/wasm`, which every TypeScript test loads                                               |
| Packages                   | `vp run --filter './packages/*' build`, because packages import each other through `dist`                                                    |

The rustup installer adds `~/.cargo/bin` to your shell profile; open a new terminal afterwards so `cargo` is on your `PATH`.

The setup does not run in CI (when `CI` is set), which installs its own tools. To skip it locally, for example offline or when you only touch docs, run `EZSYNC_SKIP_SETUP=1 vp install`.

Run `vp install` again after every pull from `main`: it also rebuilds the WASM and the packages. After you change something under `crates/` (or switch to a branch that changed them), run `./scripts/build-wasm.sh` or `vp install` again: the TypeScript packages load the WASM from `packages/client-core/wasm`, and a stale build gives confusing errors such as a glue mismatch.

## 3. Find your way around

| Path                                                 | What lives there                                                                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `crates/ezsync-core`                                 | every sync rule, with no I/O; `no_std`. Start with `crates/README.md`              |
| `crates/ezsync-wasm`                                 | the browser bindings, and their tests on sql.js and PGlite                         |
| `crates/ezsync`                                      | the native Rust client (rusqlite, tokio, Durable Object transport)                 |
| `crates/ezsync-mobile`                               | the iOS and Android libraries, and the bridge between them and `crates/ezsync`     |
| `packages/client-react-native`                       | the React Native package, on the messages of `crates/ezsync-mobile/src/bridge.rs`  |
| `packages/client-storage-tauri`                      | the Tauri plugin: its Rust crate in `src`, its npm package in `guest-js`           |
| `crates/ezsync-conformance/scenarios`                | JSON scenarios every runtime must pass                                             |
| `packages/client-core`                               | the public TypeScript API, leader election, and the host the WASM engine runs on   |
| `packages/client-storage-*`                          | database engines: in a worker for browsers, native SQLite for Node.js and Electron |
| `packages/client-drizzle`, `client-typeorm`          | ORM adapters                                                                       |
| `packages/client-firebase`, `sync-durable-object`    | sync backends                                                                      |
| `packages/client-react`, `-vue`, `-svelte`, `-solid` | functions for components, on `packages/client-core/src/bindings`                   |
| `packages/client-conflict-resolution`                | ready-made conflict policies                                                       |
| `examples/`                                          | todo apps that use the packages from the workspace                                 |
| `docs/`                                              | user docs; `architecture.md` holds the design decisions (ADRs)                     |
| `scripts/`                                           | WASM build and size check, benchmark, test fixtures                                |

## 4. Make a change

1. **Branch from `main`** with a [Conventional Branch](https://conventional-branch.github.io/) name:

   ```bash
   git switch main && git pull
   git switch -c fix/queue-ordering
   ```

2. **Write the test first** when you fix a bug: it should fail before your change and pass after.
3. **Make the change**, keeping to one purpose.
4. **Update the docs** a user would read: the guide for each platform it changes (web pages in `docs/guides/`, and `docs/ios/`, `docs/android/` and `docs/react-native/`), the package page in `docs/api/`, and `docs/guides/upgrading.md` for anything breaking. The `docs` job builds [ez-kits.org](https://ez-kits.org/sync) with them, and runs every live demo with the packages of your pull request. Cloudflare posts a link there to preview them on Ez Kits, with the released packages. To see them while you write, put a checkout of [ez-kits](https://github.com/Ez-Kits/ez-kits), which describes the format, next to this one and run `EZ_DOCS=sync=../sync/docs pnpm dev` there.
5. **Commit** with a [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) message. The git hooks that `vp install` sets up (in `.vite-hooks/`) check your work on every commit:
   - `pre-commit` checks the branch name (and refuses commits on `main`), then runs `vp check --fix` on the staged files.
   - `commit-msg` checks the message: a known type, an optional scope, a lowercase one-line description with no trailing period, and no body, trailers or tool names. Merge, `fixup!` and `squash!` commits are let through.

   When a hook refuses, it says which rule failed and how to fix it. Both checks live in `scripts/git-conventions.mjs`. To skip the hooks once, for example for a work-in-progress commit you will squash, run `VP_GIT_HOOKS=0 git commit ...`; CI still checks the PR title.

   ```bash
   git commit -m "fix(client-core): keep queued writes in order after a reconnect"
   ```

### TypeScript changes

```bash
vp check                         # format, lint, type check (type-aware lint)
vp run test:coverage             # every test project, 100% coverage of packages/*/src
```

To work on one package, run its scripts from its folder, for example `cd packages/client-core && vp test`. `vp run dev` at the root rebuilds every package on change.

If you change an exported type, update the package's `*.test-d.ts` and check it with `vp run test:types` in that package.

### Rust changes

Run all of these before you push, in this order. CI runs the same list.

```bash
cargo fmt --all
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo llvm-cov clean --workspace
cargo llvm-cov -p ezsync-core --fail-under-lines 100 --fail-under-functions 100 --fail-under-regions 100
./scripts/wasm-size.sh                       # builds the WASM; fails past 120 KB gzipped, warns past 80 KB
(cd crates/ezsync-wasm && vp test)           # the WASM engine on sql.js and PGlite
vp run test:coverage                         # the TypeScript packages on the new WASM
```

Things to know:

- **Coverage counts each test crate on its own.** A public `async fn` is compiled again in every test crate, and the report keeps the best copy, not the union. Cover the success path of a new public engine function in a unit test inside its own crate, not only in `tests/`.
- **Watch the size.** The WASM budget is 80 KB gzipped (hard limit 120 KB). Avoid `format!`, `serde_json` and float formatting in `ezsync-core`; the existing `json` module already writes numbers the way JavaScript does.
- **Change behaviour, add a scenario.** Add or change a JSON file in `crates/ezsync-conformance/scenarios` in the same PR. Change an existing scenario only when the behaviour is meant to change.
- **Mind the speed.** Sync must stay as fast as the last release. For changes on the write or pull path, compare with `main` using `vp node scripts/bench/sync-bench.mjs <repo root> sqlite|postgres <runs>`, and put the numbers in the PR.
- **The Durable Object end-to-end test** needs built packages: `vp run --filter './packages/*' build`, then `vp run test:native` in `packages/sync-durable-object`. It starts `wrangler dev` and the native example.
- **The Electron end-to-end test** needs built packages too: run `vp run test:e2e` in `packages/client-storage-electron`. It opens real windows, so on Linux without a display put `xvfb-run -a` in front of `node tests-e2e/run.ts`. The first run downloads Electron.
- **The Tauri end-to-end test** works the same way: `vp run test:e2e` in `packages/client-storage-tauri`. It compiles the plugin, which needs [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/). For a change to its Rust code, also run `cargo fmt --all`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace` in that folder, which is a Cargo workspace of its own.

- **The mobile libraries** wrap the native client, so a change to its API reaches them too. Test them as [their README](../crates/ezsync-mobile/README.md) says. You need a JDK for Kotlin, and a Mac or a Swift toolchain for Swift. The Android library itself also needs the Android SDK and `cargo-ndk`.
- **The React Native package** talks to the engine through JSON messages, so change `src/messages.ts` and `crates/ezsync-mobile/src/bridge.rs` together. `vp run test:native` in `packages/client-react-native` runs it on the real engine, on your computer. `node tests-e2e/run.ts android` or `ios` does the same in an app, on a running emulator or simulator. The example in `examples/react-native` is not in the workspace, because Expo pins its own versions of React and TypeScript.

## 5. Open a pull request

1. Push your branch: `git push -u origin fix/queue-ordering`.
2. Open a PR to `main`. Its **title** must be a Conventional Commit, because it becomes the single commit on `main` and drives the version bump (see [release flow](release-flow.md#how-a-title-becomes-a-version)).
3. In the description, say what changed, why, how you tested it, and link the issue. For a breaking change, say what users must do.
4. Wait for CI:

   | Job        | What it runs                                                                                                                                                                                                 |
   | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `wasm`     | builds the WASM core once and reports its size                                                                                                                                                               |
   | `check`    | builds packages, `vp check`, `vp test`                                                                                                                                                                       |
   | `rust`     | fmt, clippy, tests, coverage, `cargo publish --dry-run`, WASM tests, native Durable Object test                                                                                                              |
   | `Mobile`   | only for changes to `crates/`, the React Native package or the mobile examples: the Swift and Kotlin libraries against the real Durable Object, and all three in an Android emulator and an iPhone simulator |
   | `docs`     | builds ez-kits.org with your docs, and runs the live demos with your packages                                                                                                                                |
   | `PR title` | the title is a Conventional Commit                                                                                                                                                                           |

5. Fix what fails and push new commits. Do not force-push a branch that is under review.

## 6. Review and merge

- A maintainer reviews. Resolve each comment with a change or a reply.
- Maintainers **squash-merge** only. The squash commit is the PR title, with the PR number added, such as `fix(client-core): keep queued writes in order (#42)`. Clear the generated commit body so no co-author trailers reach `main`.
- Delete the branch after merge.

## Large features on a long-lived branch

A change too big for one PR (like the Rust rewrite) lives on a long-lived branch, `feature/<name>`, cut from `main`:

1. Each step is its own PR from `feature/<name>-<step>` into `feature/<name>`, with the same checks and squash merge as above.
2. Merge `main` into the long-lived branch when it falls behind, in a PR of its own.
3. When the whole feature is done and every package works, one PR goes from `feature/<name>` to `main`, titled as the change users see (for example `feat!: rewrite the sync engine in rust`). It is squash-merged, so it releases as one version.

## When something breaks

| Symptom                                                              | Fix                                                                                                                                      |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A test cannot load `ezsync_wasm_bg.wasm`, or the glue does not match | run `./scripts/build-wasm.sh` (or `vp install`)                                                                                          |
| Type errors that point into another package's `dist`                 | `vp run --filter './packages/*' build` (or `vp install`)                                                                                 |
| `wasm-opt: command not found`                                        | run `vp install`, which installs binaryen, or set `WASM_OPT=<path to wasm-opt>`                                                          |
| `wasm-bindgen` schema version mismatch                               | run `vp install`, which installs `wasm-bindgen-cli 0.2.100`                                                                              |
| Coverage below 100% after a Rust change                              | `cargo llvm-cov clean --workspace`, then rerun; then add the missing test                                                                |
| The wa-sqlite IndexedDB leader test fails locally                    | it needs Web Locks, which Node 22 lacks; use Node 24                                                                                     |
| `vp install` stops at `[ezsync setup]`                               | read the step it names, fix it (often the network or a missing compiler), and run `vp install` again; or skip with `EZSYNC_SKIP_SETUP=1` |
| Tooling behaves oddly                                                | `vp env doctor`, and include the output when you ask for help                                                                            |
