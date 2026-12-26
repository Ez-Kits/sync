import { initializeApp } from "firebase/app";
import { connectDatabaseEmulator, getDatabase } from "firebase/database";

// A `demo-` project id needs no Firebase account: it only talks to the local emulator.
// For a real project, use the config from the Firebase console and drop the emulator line.
const app = initializeApp({
  projectId: "demo-ezsync-example",
  databaseURL: "http://127.0.0.1:9000?ns=demo-ezsync-example",
});

export const database = getDatabase(app);
connectDatabaseEmulator(database, "127.0.0.1", 9000);
