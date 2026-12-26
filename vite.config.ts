import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    projects: [
      "./packages/client-core",
      "./packages/client-drizzle",
      "./packages/client-react",
      "./packages/client-typeorm",
      "./packages/client-firebase",
      "./packages/client-conflict-resolution",
      "./packages/client-storage-sqljs",
      "./packages/client-storage-pglite",
      "./packages/client-storage-sqlite-wasm",
      "./packages/client-storage-wa-sqlite",
      "./packages/sync-durable-object",
      "./packages/sync-durable-object/vite.workers.config.ts",
      "./packages/sync-durable-object/tests-e2e/vite.config.ts",
    ],
    coverage: {
      provider: "istanbul",
      include: ["packages/*/src/**/*.{ts,tsx}"],
      exclude: ["packages/*/src/**/*.d.ts", "packages/*/src/**/types.ts"],
      reporter: ["text", "html"],
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
  staged: {
    "*": "vp check --fix",
  },
  // The demos in docs import the code of the guides, which only ez-kits can do. Its check runs them.
  lint: { ignorePatterns: ["docs/demos/**"], options: { typeAware: true, typeCheck: true } },
  // release-please writes the first two in its own format on every release PR.
  fmt: { ignorePatterns: ["**/CHANGELOG.md", ".release-please-manifest.json", "docs/**"] },
});
