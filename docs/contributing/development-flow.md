# Development flow

This guide takes you from a fresh clone to a merged pull request. Read [CONTRIBUTING.md](../../CONTRIBUTING.md) first for the rules every change follows.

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

| Tool                                 | Version               | Why                                        | Install                                                                      |
| ------------------------------------ | --------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- |
| Node.js                              | 24.11 or newer        | runs everything TypeScript                 | your Node version manager                                                    |
| [Vite+](https://viteplus.dev) (`vp`) | latest                | package manager, build, lint, format, test | see the Vite+ guide                                                          |
| Rust                                 | stable, 1.85 or newer | the sync core and the native crate         | [rustup](https://rustup.rs)                                                  |
| `wasm32-unknown-unknown` target      |                       | compiles the core to WebAssembly           | `rustup target add wasm32-unknown-unknown`                                   |
| `wasm-bindgen-cli`                   | exactly 0.2.100       | generates the JS glue for the WASM         | `cargo install wasm-bindgen-cli --version 0.2.100`                           |
| binaryen (`wasm-opt`)                | 123                   | shrinks the WASM                           | `npm install --global binaryen@123`                                          |
| `cargo-llvm-cov`                     | latest                | Rust coverage                              | `cargo install cargo-llvm-cov` and `rustup component add llvm-tools-preview` |

You only need the Rust tools if you build the WASM yourself, and every TypeScript test needs the WASM. So in practice, install them all.

## 2. Clone and build

```bash
git clone https://github.com/Ez-Kits/sync.git
cd sync
vp install                                  # dependencies for every package and example
./scripts/build-wasm.sh                     # the Rust core into packages/client-core/wasm
vp run --filter './packages/*' build        # packages import each other through dist
vp check && vp test                         # everything should pass before you change anything
```

Run `vp install` again after every pull from `main`. Run `./scripts/build-wasm.sh` again after every change under `crates/` (or after switching to a branch that changed them): the TypeScript packages load the WASM from `packages/client-core/wasm`, and a stale build gives confusing errors such as a glue mismatch.

## 3. Find your way around

| Path                                                  | What lives there                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| `crates/ezsync-core`                                  | every sync rule, with no I/O; `no_std`. Start with `crates/README.md`            |
| `crates/ezsync-wasm`                                  | the browser bindings, and their tests on sql.js and PGlite                       |
| `crates/ezsync`                                       | the native Rust client (rusqlite, tokio, Durable Object transport)               |
| `crates/ezsync-conformance/scenarios`                 | JSON scenarios every runtime must pass                                           |
| `packages/client-core`                                | the public TypeScript API, leader election, and the host the WASM engine runs on |
| `packages/client-storage-*`                           | browser database engines in a worker                                             |
| `packages/client-drizzle`, `client-typeorm`           | ORM adapters                                                                     |
| `packages/client-firebase`, `sync-durable-object`     | sync backends                                                                    |
| `packages/client-react`, `client-conflict-resolution` | React hooks, ready-made conflict policies                                        |
| `examples/`                                           | todo apps that use the packages from the workspace                               |
| `docs/`                                               | user docs; `architecture.md` holds the design decisions (ADRs)                   |
| `scripts/`                                            | WASM build and size check, benchmark, test fixtures                              |

## 4. Make a change

1. **Branch from `main`** with a [Conventional Branch](https://conventional-branch.github.io/) name:

   ```bash
   git switch main && git pull
   git switch -c fix/queue-ordering
   ```

2. **Write the test first** when you fix a bug: it should fail before your change and pass after.
3. **Make the change**, keeping to one purpose.
4. **Update the docs** a user would read: the guide in `docs/guides/`, the package page in `docs/api/`, and `docs/guides/upgrading.md` for anything breaking.
5. **Commit** with a [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) message. A pre-commit hook runs `vp check --fix` on staged files.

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

## 5. Open a pull request

1. Push your branch: `git push -u origin fix/queue-ordering`.
2. Open a PR to `main`. Its **title** must be a Conventional Commit, because it becomes the single commit on `main` and drives the version bump (see [release flow](release-flow.md#how-a-title-becomes-a-version)).
3. In the description, say what changed, why, how you tested it, and link the issue. For a breaking change, say what users must do.
4. Wait for CI:

   | Job        | What it runs                                                                                    |
   | ---------- | ----------------------------------------------------------------------------------------------- |
   | `wasm`     | builds the WASM core once and reports its size                                                  |
   | `check`    | builds packages, `vp check`, `vp test`                                                          |
   | `rust`     | fmt, clippy, tests, coverage, `cargo publish --dry-run`, WASM tests, native Durable Object test |
   | `PR title` | the title is a Conventional Commit                                                              |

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

| Symptom                                                              | Fix                                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A test cannot load `ezsync_wasm_bg.wasm`, or the glue does not match | run `./scripts/build-wasm.sh`                                             |
| Type errors that point into another package's `dist`                 | `vp run --filter './packages/*' build`                                    |
| `wasm-opt: command not found`                                        | install binaryen, or set `WASM_OPT=<path to wasm-opt>`                    |
| `wasm-bindgen` schema version mismatch                               | install exactly `wasm-bindgen-cli 0.2.100`                                |
| Coverage below 100% after a Rust change                              | `cargo llvm-cov clean --workspace`, then rerun; then add the missing test |
| The wa-sqlite IndexedDB leader test fails locally                    | it needs Web Locks, which Node 22 lacks; use Node 24                      |
| Tooling behaves oddly                                                | `vp env doctor`, and include the output when you ask for help             |
