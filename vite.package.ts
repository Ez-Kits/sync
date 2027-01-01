import { defineConfig, type PluginOption } from "vite-plus";

interface PackageConfigOptions {
  /** Build entries; `index.ts` of the source when left out. */
  entry?: string[] | Record<string, string>;
  /** Folder of the TypeScript source. Defaults to `src`. */
  source?: string;
  /** Folder of the build. Defaults to `dist`. */
  outDir?: string;
  /** Extension of the built files. Defaults to `mjs`. */
  extension?: "js";
  /** Entries built as one CommonJS file each, e.g. a sandboxed Electron preload script. */
  commonjsEntry?: string[];
  /** Replaces the default test files, for a second config that runs other tests. */
  tests?: string[];
  /** Added to the default test files, e.g. `.test.tsx`. */
  extraTests?: string[];
  /** Added to the default type-level test files. */
  extraTypeTests?: string[];
  environment?: "jsdom";
  setupFiles?: string[];
  /** Added to the files coverage leaves out. */
  coverageExclude?: string[];
  /** Vite plugins, e.g. `cloudflareTest()` to run the tests in workerd. */
  plugins?: PluginOption[];
}

/** The Vite+ config every package under `packages/` shares. */
export function definePackageConfig(options: PackageConfigOptions = {}) {
  const {
    entry,
    commonjsEntry,
    source = "src",
    outDir = "dist",
    tests = ["tests/**/*.test.ts"],
    extraTests = [],
    extraTypeTests = [],
    coverageExclude = [],
  } = options;
  const build = {
    dts: { generator: "tsgo" as const },
    outDir,
    ...(options.extension && { fixedExtension: false }),
    entry: entry ?? [`${source}/index.ts`],
  };
  return defineConfig({
    ...(options.plugins && { plugins: options.plugins }),
    pack: commonjsEntry
      ? // Two builds share `dist`: neither may empty it or write `exports` for its half.
        [
          { ...build, clean: false },
          { ...build, clean: false, entry: commonjsEntry, format: "cjs" },
        ]
      : { ...build, exports: true },
    lint: { options: { typeAware: true, typeCheck: true } },
    fmt: {},
    test: {
      include: [...tests, ...extraTests],
      ...(options.environment && {
        environment: options.environment,
        // Left untransformed, like an app's dependencies: in a browser-like environment Vite
        // would rewrite the core's WASM file URL into one served over HTTP, and sql.js could
        // resolve to its browser build, which fetches its own.
        server: { deps: { external: [/\/packages\/client-(core|storage-sqljs)\/dist\//] } },
      }),
      ...(options.setupFiles && { setupFiles: options.setupFiles }),
      // Type-level tests guarding the public API; run with `vp run test:types`.
      typecheck: {
        enabled: true,
        include: ["tests/types/**/*.test-d.ts", ...extraTypeTests],
        tsconfig: "./tsconfig.test.json",
      },
      coverage: {
        provider: "istanbul",
        include: [`${source}/**/*.{ts,tsx}`],
        exclude: [`${source}/**/*.d.ts`, `${source}/**/types.ts`, ...coverageExclude],
        reporter: ["text", "html"],
        thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
      },
    },
  });
}
