import { createTauriDBStorage } from "@ez-kits/tauri-plugin-ezsync";
import { migrate } from "./migrations.ts";

/** Every window creates this storage; the leading one opens the file. */
export const dbStorage = createTauriDBStorage({
  // In the app's data folder.
  filename: "todos.db",
  migrate,
});
