import type { Stage } from "ez-demo";

export async function showApp(stage: Stage) {
  const { default: App } = await import("./files/src/App.svelte");
  stage.mount(App, "block");
}

export async function firstSync() {
  const { default: Todos } = await import("./show-the-first-sync/src/Todos.svelte");
  const { default: SyncController } = await import("./start-sync/src/SyncController.svelte");
  return { Todos, SyncController };
}

export async function userRoot() {
  return (await import("./one-client-per-user/src/Root.svelte")).default;
}
