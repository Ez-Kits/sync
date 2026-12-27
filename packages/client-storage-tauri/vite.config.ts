import { definePackageConfig } from "../../vite.package";

// The layout of a Tauri plugin: https://v2.tauri.app/develop/plugins/
export default definePackageConfig({ source: "guest-js", outDir: "dist-js" });
