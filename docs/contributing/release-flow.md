# Release flow

Releases are automated from `main` with [release-please](https://github.com/googleapis/release-please). Nobody edits versions or changelogs of the npm packages by hand: the titles of merged pull requests decide them. This guide is for everyone who merges, and for maintainers who publish.

```mermaid
flowchart LR
  A[PR squash-merged<br/>to main] --> B[release-please<br/>updates the release PR]
  B --> C{Maintainer merges<br/>release PR?}
  C -- not yet --> A
  C -- yes --> D[Tags + GitHub releases]
  D --> E[Publish job:<br/>build, test, stage on npm]
  E --> F[Maintainer approves<br/>staged versions with 2FA]
  F --> G[Live on npm]
```

## How a title becomes a version

Each PR is squash-merged, so its title is one commit on `main`. release-please reads those commits since the last release and bumps every package whose files the commit touched.

All packages are below 1.0, so the bumps are shifted down one level:

| PR title type                                               | Example                                   | Bump below 1.0        | In the changelog                          |
| ----------------------------------------------------------- | ----------------------------------------- | --------------------- | ----------------------------------------- |
| `feat`, `fix`, `perf`, `revert`                             | `fix(client-core): keep deletes in order` | patch: 0.4.1 to 0.4.2 | Features, Bug Fixes, Performance, Reverts |
| any type with `!`, or a `BREAKING CHANGE:` footer           | `feat(client-core)!: rename sync options` | minor: 0.4.1 to 0.5.0 | Breaking Changes, plus its section        |
| `refactor`, `docs`, `test`, `build`, `ci`, `style`, `chore` | `docs: explain parked writes`             | none                  | hidden                                    |

So pick the title with care: it is the only place the release reads. A user-visible fix titled `chore:` never ships a version; a breaking change without `!` ships as a patch and breaks apps silently. The `PR title` check enforces the format, not the meaning; reviewers check the meaning.

The `node-workspace` plugin keeps workspace dependencies in step: when a package is bumped, packages that depend on it get their dependency range updated and a release of their own.

## Step by step

### 1. Merge work to `main`

Every merged PR with a releasing type updates one open pull request titled `chore: release main`. It holds:

- the new version in each bumped `packages/*/package.json`,
- each package's `CHANGELOG.md` entry, built from the PR titles,
- the new versions in `.release-please-manifest.json`.

Leave this PR alone while work is still landing; it keeps itself up to date. Do not edit versions or changelogs in other PRs.

### 2. Decide to release

A maintainer decides when to cut a release, for example after a fix users are waiting for, or once a breaking change has its upgrade guide ready. Before merging the release PR:

- [ ] CI on `main` is green.
- [ ] The changelog in the release PR reads correctly. If a merged PR had the wrong title, edit that merged PR's description and add the right commit between `BEGIN_COMMIT_OVERRIDE` and `END_COMMIT_OVERRIDE` lines; release-please uses it on its next run.
- [ ] A breaking change has its section in `docs/guides/upgrading.md`.
- [ ] The docs in `docs/` match the release (they ship inside the `client-core` package).

Then squash-merge the release PR.

### 3. Tags and GitHub releases

Merging the release PR runs the `Release` workflow again. release-please now creates a tag and a GitHub release per bumped package, such as `sync-client-core-v0.5.0`, with the changelog as the notes.

### 4. Publish to npm (staged)

The `publish` job runs right after, on the same commit:

1. builds the WASM core (`./scripts/build-wasm.sh`) so it ships inside `@ez-kits/sync-client-core`,
2. builds every package and runs `vp test`,
3. for each released package: runs `prepublishOnly` (build, then copy `LICENSE`, `README.md` and, for `client-core`, `docs/` into the package), packs it with real version ranges, and runs `npm stage publish` with provenance.

The job uses npm trusted publishing, which may only **stage** versions. A version that is already published or staged is skipped, so the job is safe to rerun.

### 5. Approve the staged versions

A maintainer with publish rights on the `@ez-kits` scope approves each staged version with 2FA, using `npm stage approve` or the Staged Packages tab on npmjs.com. Only then are the versions installable. Check afterwards:

```bash
npm view @ez-kits/sync-client-core version
```

and install the new versions in one of the `examples/` apps, or a scratch app, to make sure they work together.

### 6. Publish the Rust crates

The crates in `crates/` are not handled by release-please or the publish job yet. CI only proves they would publish, with `cargo publish --dry-run --workspace` on every PR. Until publishing is automated, a maintainer releases them by hand:

1. In a `chore` PR, set the new version in `[workspace.package]` of the root `Cargo.toml` and on the `ezsync-*` path dependencies (`version = "..."`), in the root and in `crates/ezsync/Cargo.toml`. Follow the same rules as the table above.
2. After it merges, from a clean checkout of `main`:

   ```bash
   cargo publish --dry-run --workspace
   cargo publish --workspace          # needs a crates.io token with publish rights
   git tag ezsync-v<version> && git push origin ezsync-v<version>
   ```

`ezsync-wasm` and `ezsync-conformance` are internal (`publish = false`) and do not go to crates.io; the WASM ships inside the npm package.

## Hotfixes

A hotfix uses the same flow, just faster:

1. Branch `hotfix/<description>` from `main`, fix with a test, title the PR `fix(<package>): ...`.
2. Squash-merge once CI is green.
3. Merge the release PR right away, then approve the staged version.

There are no maintenance branches: fixes go to the latest version on `main`.

## When something goes wrong

| Problem                                       | What to do                                                                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The publish job failed for one package        | it stages the others and fails at the end; fix the cause and rerun the job. Published and staged versions are skipped                     |
| A version was released with a wrong changelog | edit the GitHub release notes and the `CHANGELOG.md` in a `docs` PR; do not move the tag                                                  |
| A broken version reached npm                  | ship a `fix` release; deprecate the broken one with `npm deprecate <package>@<version> "<reason>"`. Do not unpublish                      |
| A change should have released but did not     | its title had a non-releasing type; add a `BEGIN_COMMIT_OVERRIDE` block with the right title to that merged PR's description (see step 2) |
| release-please opened no release PR           | only non-releasing commits landed since the last release; that is expected                                                                |
