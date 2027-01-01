// For tools that do not read Svelte files, such as `vp check`.
declare module "*.svelte" {
  import type { Component } from "svelte";
  const component: Component<any>;
  export default component;
}
