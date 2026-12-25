#!/usr/bin/env bash
# Build the browser core and report its size. Fails when the gzipped module passes the hard
# limit; warns past the target. Needs the wasm32-unknown-unknown target, wasm-bindgen-cli
# 0.2.100 and binaryen's wasm-opt on PATH (or WASM_OPT=<path>).
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET_KB=${TARGET_KB:-80}
LIMIT_KB=${LIMIT_KB:-120}
OUT=target/wasm-size
WASM_OPT=${WASM_OPT:-wasm-opt}

cargo build -q -p ezsync-wasm --target wasm32-unknown-unknown --release
rm -rf "$OUT" && mkdir -p "$OUT"
wasm-bindgen --target web --out-dir "$OUT" target/wasm32-unknown-unknown/release/ezsync_wasm.wasm
"$WASM_OPT" -Oz --all-features "$OUT/ezsync_wasm_bg.wasm" -o "$OUT/ezsync_wasm_bg.wasm"

kb() { awk "BEGIN { printf \"%.1f\", $1 / 1024 }"; }
wasm_raw=$(wc -c <"$OUT/ezsync_wasm_bg.wasm")
wasm_gz=$(gzip -9c "$OUT/ezsync_wasm_bg.wasm" | wc -c)
js_gz=$(gzip -9c "$OUT/ezsync_wasm.js" | wc -c)

report="| Artifact | Raw | Gzipped |
| --- | --- | --- |
| ezsync_wasm_bg.wasm | $(kb "$wasm_raw") KB | $(kb "$wasm_gz") KB |
| ezsync_wasm.js | $(kb "$(wc -c <"$OUT/ezsync_wasm.js")") KB | $(kb "$js_gz") KB |

Target ${TARGET_KB} KB gzipped, limit ${LIMIT_KB} KB."
echo "$report"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '## WASM size\n\n%s\n' "$report" >>"$GITHUB_STEP_SUMMARY"; fi

if [ "$wasm_gz" -gt $((LIMIT_KB * 1024)) ]; then
  echo "::error::The WASM core is $(kb "$wasm_gz") KB gzipped, over the ${LIMIT_KB} KB limit." >&2
  exit 1
fi
if [ "$wasm_gz" -gt $((TARGET_KB * 1024)) ]; then
  echo "::warning::The WASM core is $(kb "$wasm_gz") KB gzipped, over the ${TARGET_KB} KB target."
fi
