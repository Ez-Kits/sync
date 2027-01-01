import { definePackageConfig } from "../../vite.package";

export default definePackageConfig({
  environment: "jsdom",
  // In Node, Solid resolves to its server build, which renders once.
  plugins: [
    {
      name: "solid-browser-build",
      config: () => ({
        resolve: { conditions: ["browser", "development"] },
        test: { server: { deps: { inline: [/solid-js/, /@solidjs/] } } },
      }),
    },
  ],
});
