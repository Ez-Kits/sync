/**
 * Loads the Rust core, compiled to WebAssembly (`crates/ezsync-wasm`). The module ships in the
 * package's `wasm` folder, one level up from both `src` and `dist`, and is fetched by URL in
 * browsers and workers, or read from disk where the URL is a file (Node).
 */
import init from "../wasm/ezsync_wasm.js";

export { Engine as WasmEngine, Store as WasmStore } from "../wasm/ezsync_wasm.js";

interface NodeFs {
  readFileSync(path: URL): Uint8Array;
}

interface Scope {
  process?: { getBuiltinModule?(name: string): unknown };
}

/** Node's `fs`, where the runtime has one. */
export function builtinFs(scope: Scope = globalThis as Scope): NodeFs | null {
  return (scope.process?.getBuiltinModule?.("fs") ?? null) as NodeFs | null;
}

/** What `init` loads: the module's bytes in Node, its URL elsewhere. */
export function wasmSource(url: URL, fs = builtinFs()): URL | Uint8Array {
  return url.protocol === "file:" && fs ? fs.readFileSync(url) : url;
}

let loading: Promise<unknown> | undefined;

/** Resolves once the core can be used. Loads it once; a failed load is tried again. */
export function loadCore(): Promise<void> {
  loading ??= init({
    module_or_path: wasmSource(new URL("../wasm/ezsync_wasm_bg.wasm", import.meta.url)),
  }).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading.then(() => undefined);
}
