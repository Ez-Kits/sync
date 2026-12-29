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

# The functions that Swift calls: everything else in the engine is hidden.
grep -oE '\b[a-z_]*ezsync_mobile[a-zA-Z0-9_]*\(' "$generated/$ffi.h" | tr -d '(' | sort -u | sed 's/^/_/' >"$generated/exports"

# Links a static library into one object that only has those functions. The engine carries its own
# SQLite. Left visible, its functions would replace those of the system's SQLite in the whole app,
# for GRDB and others too, but not all of them, and the mix crashes.
hide() {
  local target=$1 input=$2 output=$3 sdk triple object=$generated/engine.o roots=()
  case $target in
    aarch64-apple-ios) sdk=iphoneos triple=arm64-apple-ios$IPHONEOS_DEPLOYMENT_TARGET ;;
    aarch64-apple-ios-sim) sdk=iphonesimulator triple=arm64-apple-ios$IPHONEOS_DEPLOYMENT_TARGET-simulator ;;
    x86_64-apple-ios) sdk=iphonesimulator triple=x86_64-apple-ios$IPHONEOS_DEPLOYMENT_TARGET-simulator ;;
    aarch64-apple-darwin) sdk=macosx triple=arm64-apple-macos$MACOSX_DEPLOYMENT_TARGET ;;
    x86_64-apple-darwin) sdk=macosx triple=x86_64-apple-macos$MACOSX_DEPLOYMENT_TARGET ;;
  esac
  while read -r symbol; do roots+=("-Wl,-u,$symbol"); done <"$generated/exports"
  xcrun --sdk "$sdk" clang -target "$triple" -r -nostdlib "${roots[@]}" \
    -Wl,-exported_symbols_list,"$generated/exports" "$input" -o "$object"
  rm -f "$output"
  xcrun libtool -static "$object" -o "$output"
  # `--no-llvm-bc`: Rust's bitcode is newer than Xcode's `nm`, which otherwise can't read the object.
  xcrun nm -gUj --no-llvm-bc "$object" | sort -u >"$generated/visible"
  if ! diff <(sort -u "$generated/exports") "$generated/visible" >&2; then
    echo "The engine for $target must show the app only the functions that Swift calls." >&2
    exit 1
  fi
}

# Builds a static library for each target, and joins them into one file.
slice() {
  local output=$generated/$1/$name.a built=() target
  shift
  mkdir -p "$(dirname "$output")"
  for target in "$@"; do
    cargo build --package ezsync-mobile --lib --profile mobile --target "$target" >&2
    hide "$target" "target/$target/mobile/$name.a" "$generated/$target.a" >&2
    built+=("$generated/$target.a")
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
