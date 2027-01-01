# Release flow

Releases are automated from `main` with [release-please](https://github.com/googleapis/release-please). It covers both the npm packages and the Rust crates. Nobody edits versions or changelogs by hand: the titles of merged pull requests decide them. This guide is for everyone who merges, and for maintainers who publish.

```mermaid
flowchart LR
  A[PR squash-merged<br/>to main] --> B[release-please<br/>updates the release PR]
  B --> C{Maintainer merges<br/>release PR?}
  C -- not yet --> A
  C -- yes --> D[Tags + GitHub releases]
  D --> E[publish job:<br/>build, test, stage on npm]
  E --> F[Maintainer approves<br/>staged versions with 2FA]
  F --> G[Live on npm]
  G --> J[Maintainer runs<br/>the Docs workflow]
  D --> H[publish-crates job:<br/>test, publish to crates.io]
  H --> I[Live on crates.io]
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

### The Rust crates are one release unit

The crates in `crates/` release together under one version and one changelog (`crates/CHANGELOG.md`), as the release-please component `ezsync`. Any releasing commit that touches `crates/` bumps all of them. Their version lives in four places, all updated by release-please in the release PR:

- `crates/version.txt`, the version release-please tracks,
- `version` in `[workspace.package]` and the `ezsync-*` dependencies in the root `Cargo.toml`, and the `ezsync-macros` dependency in `crates/ezsync/Cargo.toml` (each line marked `# x-release-please-version`),
- the `ezsync*` entries in `Cargo.lock`.

Keep the `# x-release-please-version` markers when you edit those lines, and never change the versions by hand. A new workspace crate that depends on another one needs the same marker on that dependency line, and a crate that should stay internal needs `publish = false`: every other crate is published (see step 7).

The crates are not in `.release-please-manifest.json` until their first release. That first release uses `initial-version` (0.5.0) from `release-please-config.json`, so they start at the same version as the npm packages of the Rust rewrite.

## Step by step

### 1. Merge work to `main`

Every merged PR with a releasing type updates one open pull request titled `chore: release main`. It holds:

- the new version in each bumped `packages/*/package.json`, and in the crate files listed above when `crates/` changed,
- each package's `CHANGELOG.md` entry (and `crates/CHANGELOG.md`), built from the PR titles,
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

Merging the release PR runs the `Release` workflow again. release-please now creates a tag and a GitHub release per bumped package, such as `sync-client-core-v0.5.0`, and `ezsync-v0.5.0` for the crates, with the changelog as the notes.

### 4. Publish to npm (staged)

The `publish` job runs right after, on the same commit, for the released paths under `packages/`:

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

### 6. Publish the docs

Run the `Docs` workflow by hand on `main`, once the versions are on npm. It copies `docs/` to the branch `docs/0`, which [ez-kits.org](https://ez-kits.org/sync) reads, and starts a build of the site. Run it too after a change of the docs that needs no release. The site describes the newest version on npm, so wait for the release if the docs describe something new.

### 7. Publish the Rust crates

When the crates were part of the release, the `publish-crates` job runs alongside the npm job:

1. looks up every crate on crates.io, and stops if a new crate has no token to publish with,
2. runs `cargo test --workspace`,
3. publishes the crates with `scripts/publish-crates.mjs`, each after its dependencies. A version that is already on crates.io is skipped, so the job is safe to rerun.

The `publish-tauri-plugin` job does the same for `tauri-plugin-ezsync` when `packages/client-storage-tauri` was released. The job picks the way to sign in for each crate:

| The crate               | Signs in with                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| is not on crates.io yet | the repository secret `CARGO_REGISTRY_TOKEN`                                                                                              |
| is already on crates.io | [trusted publishing](https://crates.io/docs/trusted-publishing), a short-lived token for this workflow, even while the secret is also set |

Unlike npm, crates.io has no staging: the crates are live as soon as the job passes. Check them on [crates.io/crates/ezsync](https://crates.io/crates/ezsync) and [docs.rs/ezsync](https://docs.rs/ezsync).

`ezsync-wasm` and `ezsync-conformance` are internal (`publish = false`) and do not go to crates.io; the WASM ships inside the npm package.

#### Setup for a new crate

1. Before its first release, make sure the repository secret `CARGO_REGISTRY_TOKEN` holds a crates.io API token with the `publish-new` scope. It needs no other scope, and can stay for the next new crate until it expires.
2. After its first release, open the crate on crates.io, then **Settings → Trusted Publishing**, and add the GitHub repository `Ez-Kits/sync` with the workflow `release.yml`. Until then, its next version is refused.

### 8. Publish the mobile libraries

The iOS and Android libraries wrap the crates, so they release with them, under the same version:

- The `publish-swift` job builds the engine for iPhone, simulator and Mac, adds it to the GitHub release `ezsync-v<version>`, and tags the Swift package as `<version>`. The tag points to a commit that holds only the package. The version is live as soon as the job passes.
- The `publish-android` job uploads `org.ez-kits:ezsync-client` and `org.ez-kits:ezsync-android` to Maven Central. A maintainer then publishes the upload on [central.sonatype.com](https://central.sonatype.com/publishing/deployments). A published version can never be changed or removed. Without its secrets, the job warns and publishes nothing.

- `@ez-kits/sync-client-react-native` goes to npm like the other packages, but always has the version of the crates: it installs exactly that version of the Swift package and the Android library. release-please keeps them together (`linked-versions` in `release-please-config.json`), so a change to the package alone releases all of them. The package must not depend on another package of this workspace, not even in `devDependencies`: `node-workspace` would then release it with that package, and leave the native libraries behind. Approve it on npm last, once the other two can be downloaded.

#### One-time setup for Maven Central

1. Sign in to [central.sonatype.com](https://central.sonatype.com), add the namespace `org.ez-kits`, and prove that you own `ez-kits.org` with the DNS record it shows.
2. Generate a user token there. Save its two parts as the repository secrets `MAVEN_CENTRAL_USERNAME` and `MAVEN_CENTRAL_PASSWORD`.
3. Make a signing key with `gpg --full-generate-key`, and send its public half to a key server with `gpg --keyserver keyserver.ubuntu.com --send-keys <id>`.
4. Save `gpg --export-secret-keys --armor <id>` as `MAVEN_SIGNING_KEY`, and the key's password as `MAVEN_SIGNING_PASSWORD`.

## Hotfixes

A hotfix uses the same flow, just faster:

1. Branch `hotfix/<description>` from `main`, fix with a test, title the PR `fix(<package>): ...`.
2. Squash-merge once CI is green.
3. Merge the release PR right away, then approve the staged npm versions. Crates publish on their own.

There are no maintenance branches: fixes go to the latest version on `main`.

## When something goes wrong

| Problem                                       | What to do                                                                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| The publish job failed for one package        | it stages the others and fails at the end; fix the cause and rerun the job. Published and staged versions are skipped                     |
| A crate job failed                            | fix the cause and rerun it; crates already published are skipped. The error names the crate and the setting to check                      |
| A broken crate version reached crates.io      | ship a `fix` release and yank the broken one with `cargo yank --version <version> <crate>`                                                |
| A version was released with a wrong changelog | edit the GitHub release notes and the `CHANGELOG.md` in a `docs` PR; do not move the tag                                                  |
| A broken version reached npm                  | ship a `fix` release; deprecate the broken one with `npm deprecate <package>@<version> "<reason>"`. Do not unpublish                      |
| A change should have released but did not     | its title had a non-releasing type; add a `BEGIN_COMMIT_OVERRIDE` block with the right title to that merged PR's description (see step 2) |
| release-please opened no release PR           | only non-releasing commits landed since the last release; that is expected                                                                |
