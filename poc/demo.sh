#!/usr/bin/env bash
# One Rust core, three clients: native (rusqlite), browser on SQLite (sql.js) and browser on
# Postgres (PGlite), syncing through one server.
set -euo pipefail
cd "$(dirname "$0")"
PORT=${PORT:-8787}
URL="http://localhost:$PORT"
rm -rf .data && mkdir -p .data

cargo build -q -p ezsync --example todo
cargo build -q -p ezsync-wasm --target wasm32-unknown-unknown --release
wasm-bindgen --target web --out-dir pkg ../target/wasm32-unknown-unknown/release/ezsync_wasm.wasm

node server.mjs "$PORT" & SERVER=$!
trap 'kill $SERVER' EXIT
sleep 0.5

native() { ../target/debug/examples/todo .data/native.db "$URL" "$@"; }
web()    { node client/todo.ts sqlite .data/web.sqlite "$URL" "$@"; }
pg()     { node client/todo.ts postgres .data/pglite "$URL" "$@"; }
step()   { printf '\n== %s\n' "$*"; }

step "Native app adds a todo offline, then syncs"
native add 1 "Buy milk"
native sync

step "Browser (SQLite) syncs, adds one, completes the first"
web sync
web add 2 "Walk the dog"
web done 1
web sync

step "Browser (Postgres) catches up from scratch"
pg sync

step "Conflict: native renames todo 2 while Postgres completes it, both offline"
native sync
native rename 2 "Walk the dog (long route)"
pg done 2
native sync
pg sync   # its push meets rev 2 on the server: conflict, local wins, the rename is kept, rev 3 pushed

step "Postgres deletes todo 1; everyone converges"
pg delete 1
pg sync
native sync
web sync
