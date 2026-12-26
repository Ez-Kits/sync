import { defineConfig } from "vite-plus";

// `wrangler dev` serves the Worker on port 8787. The page calls `/api/sync` on its own origin,
// as it would when the Worker serves both in production; this forwards it, WebSocket included.
const proxy = { "/api": { target: "http://127.0.0.1:8787", ws: true } };

export default defineConfig({
  // The storage worker imports modules, so build it as an ES module worker.
  worker: { format: "es" },
  server: { proxy },
  preview: { proxy },
});
