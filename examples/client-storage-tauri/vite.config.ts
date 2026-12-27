import { defineConfig } from "vite-plus";

export default defineConfig({
  // The address src-tauri/tauri.conf.json opens during development.
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
