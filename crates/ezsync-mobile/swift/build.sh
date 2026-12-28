#!/usr/bin/env bash
# Builds the Rust engine and its Swift bindings into this package:
#
#   ./build.sh          for tests on this computer (macOS or Linux)
#   ./build.sh release  for every device: iPhone, simulator and Mac (needs macOS)
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../../.."
name=libezsync_mobile
ffi=ezsync_mobileFFI

# Keep in step with Package.swift.
export IPHONEOS_DEPLOYMENT_TARGET=15.0
export MACOSX_DEPLOYMENT_TARGET=12.0

# The bindings, from a debug build: a release build strips the metadata they are made from.
cargo build --package ezsync-mobile
case $(uname) in
  Darwin) library=target/debug/$name.dylib ;;
  *) library=target/debug/$name.so ;;
esac
generated=$(mktemp -d)
trap 'rm -rf "$generated"' EXIT
cargo run --package ezsync-mobile --features bindgen --bin uniffi-bindgen -- \
  generate --no-format --language swift --out-dir "$generated" "$library"
rm -rf "$here/Engine" "$here/Sources/EzSyncFFI"
mkdir -p "$here/Engine" "$here/Sources/EzSyncFFI"
cp "$generated/EzSyncFFI.swift" "$here/Sources/EzSyncFFI/"

if [[ $(uname) != Darwin ]]; then
  mkdir "$here/Engine/linux"
  cp "$generated/$ffi.h" "$here/Engine/linux/"
  cat >"$here/Engine/linux/module.modulemap" <<MAP
module $ffi {
  header "$ffi.h"
  link "ezsync_mobile"
  export *
}
MAP
  exit
fi

# In a folder of its own, so it does not clash with another library's module.modulemap.
headers=$generated/headers
mkdir -p "$headers/$ffi"
cp "$generated/$ffi.h" "$headers/$ffi/"
cp "$generated/$ffi.modulemap" "$headers/$ffi/module.modulemap"

# Builds a static library for each target, and joins them into one file.
slice() {
  local output=$generated/$1/$name.a built=() target
  shift
  mkdir -p "$(dirname "$output")"
  for target in "$@"; do
    cargo build --package ezsync-mobile --lib --profile mobile --target "$target" >&2
    built+=("target/$target/mobile/$name.a")
  done
  lipo -create "${built[@]}" -output "$output"
  slices+=(-library "$output" -headers "$headers")
}

slices=()
if [[ ${1:-} == release ]]; then
  slice ios aarch64-apple-ios
  slice simulator aarch64-apple-ios-sim x86_64-apple-ios
  slice mac aarch64-apple-darwin x86_64-apple-darwin
else
  slice mac "$(rustc -vV | sed -n 's/^host: //p')"
fi
xcodebuild -create-xcframework "${slices[@]}" -output "$here/Engine/$ffi.xcframework"
