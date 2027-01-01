// `vue-tsc` checks templates, but does not support TypeScript 7 yet.
declare module "*.vue" {
  import type { Component } from "vue";
  const component: Component;
  export default component;
}
