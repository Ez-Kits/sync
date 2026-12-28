#!/usr/bin/env bash
# Publishes the Swift package of a release, on macOS:
#
#   GH_TOKEN=... ./release.sh <version>
#
# Swift Package Manager reads a package from the root of a repository, at a tag that is only a
# version. So this uploads the engine to the crates' GitHub release, and tags a commit that holds
# nothing but the package. The commit is on no branch.
set -euo pipefail

version=$1
here=$(cd "$(dirname "$0")" && pwd)
repo=${GITHUB_REPOSITORY:-Ez-Kits/sync}
release=ezsync-v$version
archive=ezsync_mobileFFI.xcframework.zip
cd "$here"

if git ls-remote --exit-code --tags origin "refs/tags/$version" >/dev/null; then
  echo "::notice::the Swift package $version is already published, skipping"
  exit 0
fi

./build.sh release
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ditto -c -k --sequesterRsrc --keepParent Engine/ezsync_mobileFFI.xcframework "$work/$archive"
checksum=$(swift package compute-checksum "$work/$archive")
gh release upload "$release" "$work/$archive" --repo "$repo" --clobber

mkdir "$work/package"
cp -R Sources Tests README.md "$here/../../../LICENSE" "$work/package/"
url=https://github.com/$repo/releases/download/$release/$archive
awk -v target="let engine: Target = .binaryTarget(name: \"ezsync_mobileFFI\", url: \"$url\", checksum: \"$checksum\")" '
  /engine:begin/ { print target; skip = 1 }
  !skip { print }
  /engine:end/ { skip = 0 }
' Package.swift >"$work/package/Package.swift"
grep -q "$checksum" "$work/package/Package.swift"
(cd "$work/package" && swift package describe >/dev/null && rm -rf .build)

# Commits the folder without touching this checkout.
export GIT_INDEX_FILE=$work/index GIT_AUTHOR_NAME=github-actions[bot] GIT_COMMITTER_NAME=github-actions[bot]
export GIT_AUTHOR_EMAIL=41898282+github-actions[bot]@users.noreply.github.com
export GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
git_dir=$(git rev-parse --absolute-git-dir)
git --git-dir "$git_dir" --work-tree "$work/package" add --all --force
commit=$(git commit-tree "$(git write-tree)" -m "chore: release the swift package $version")
git push origin "$commit:refs/tags/$version"
