import { createElectronDBStorage } from "@ez-kits/sync-client-storage-electron";

/** Every window connects to the database that src/main/main.ts opens. */
export const dbStorage = createElectronDBStorage({ key: "todos" });
