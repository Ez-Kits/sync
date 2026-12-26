# Contributing to EzSync

Thanks for helping. This page is the short version: what we expect from every change. Two longer guides cover the details:

- [Development flow](docs/contributing/development-flow.md): set up the repo, make a change, test it and get it merged.
- [Release flow](docs/contributing/release-flow.md): how merged changes become npm packages and Rust crates.

## Ways to help

- **Report a bug.** Open an issue with the package and version, the storage engine (sql.js, SQLite WASM, wa-sqlite, PGlite or native SQLite), the sync backend, what you did, what you expected and what happened. A failing test or a small repro is the fastest path to a fix.
- **Suggest a feature.** Open an issue first and describe the problem, not only the solution. Sync rules are shared by the browser and native clients, so a change in behaviour needs agreement before code.
- **Fix docs.** Small fixes can go straight to a pull request.
- **Send code.** Pick an issue, say in it that you are working on it, then follow the [development flow](docs/contributing/development-flow.md).

## The rules every change follows

These come from [`AGENTS.md`](AGENTS.md), which people and coding agents both follow. Git hooks check the branch name and commit message on every commit, and CI checks most of the rest.

1. **Branch names** follow [Conventional Branch](https://conventional-branch.github.io/): `<type>/<description>` in lowercase with hyphens, such as `feature/pull-readiness` or `fix/queue-ordering`. Types: `feature/` (or `feat/`), `bugfix/` (or `fix/`), `hotfix/`, `release/`, `chore/`, `refactor/`. No hashes or tool names in branch names.
2. **Commits and PR titles** follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): one lowercase, imperative line with no trailing period, such as `fix(client-firebase): keep deletes in order`. The scope is the folder name under `packages/` (or a crate name). Add `!` for a breaking change. No tool names or co-author trailers.
3. **Tests stay at 100% coverage.** TypeScript: `vp run test:coverage` at the repo root must report 100% statements, branches, functions and lines for `packages/*/src`. Rust: `ezsync-core` must stay at 100% lines, functions and regions. Do not lower thresholds or add coverage-ignore comments.
4. **Sync behaviour changes come with a conformance scenario** in `crates/ezsync-conformance/scenarios`, which the Rust core, the native client and the WASM build on sql.js and PGlite all run.
5. **The public TypeScript API stays type-safe.** The `*.test-d.ts` type tests must pass. If you change an exported type, update its type test and its page under `docs/api/`.
6. **Docs move with code.** A change users can see updates the matching page in `docs/` in the same pull request. A breaking change also updates `docs/guides/upgrading.md`.
7. **Never edit versions or changelogs by hand**, in `package.json`, `Cargo.toml`, `Cargo.lock`, `crates/version.txt` or any `CHANGELOG.md`. release-please owns them (see the [release flow](docs/contributing/release-flow.md)).
8. **Follow every `AGENTS.md`** in the folders you touch.

## Pull requests

- Keep one purpose per pull request. Split unrelated changes.
- The PR title is the commit that lands on `main` (we squash-merge), and it decides the next version. A `PR title` check enforces the format. See the [release flow](docs/contributing/release-flow.md#how-a-title-becomes-a-version) for which types release.
- Describe what changed, why, and how you tested it. Link the issue.
- All CI jobs must be green: `wasm`, `check`, `rust` and `PR title`.
- A maintainer reviews and squash-merges. Answer review comments with a new commit, not a force-push, so reviewers can see what changed.

## Before you push

```bash
vp check                  # format, lint and type check
vp run test:coverage      # all TypeScript tests, 100% coverage
```

If you touched `crates/`, also run the Rust checks listed in the [development flow](docs/contributing/development-flow.md#rust-changes).

## License

By contributing you agree that your work is released under the [MIT License](LICENSE).
