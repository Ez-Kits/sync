#!/usr/bin/env bash
# Build the browser core into packages/client-core/wasm, where @ez-kits/sync-client-core loads
# it from (in its sources and, once packed, next to dist). Needs the wasm32-unknown-unknown
# target, wasm-bindgen-cli 0.2.100 and binaryen's wasm-opt: WASM_OPT=<path>, else wasm-opt on PATH,
# else the one the binaryen devDependency puts in node_modules/.bin.
set -euo pipefail
cd "$(dirname "$0")/.."

OUT=packages/client-core/wasm
WASM_OPT=${WASM_OPT:-$(command -v wasm-opt || echo node_modules/.bin/wasm-opt)}

cargo build -q -p ezsync-wasm --target wasm32-unknown-unknown --release
rm -rf "$OUT" && mkdir -p "$OUT"
wasm-bindgen --target web --omit-default-module-path --out-dir "$OUT" target/wasm32-unknown-unknown/release/ezsync_wasm.wasm
"$WASM_OPT" -Oz --all-features "$OUT/ezsync_wasm_bg.wasm" -o "$OUT/ezsync_wasm_bg.wasm"
