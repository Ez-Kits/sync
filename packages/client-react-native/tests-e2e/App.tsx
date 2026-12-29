import * as sync from "@ez-kits/sync-client-react-native";
import * as syncDrizzle from "@ez-kits/sync-client-react-native/drizzle";
import { openDatabaseAsync } from "expo-sqlite";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { runChecks, runDatabaseChecks } from "./checks";
import Todos from "./Todos";

// Takes the place of the example's App.tsx, which is Todos.tsx here.

/** The run script waits for this. As an error, because iOS drops other logs of a release build. */
const report = (result: string) => console.error(`EZSYNC CHECKS ${result}`);

export default function App() {
  const [isDone, setIsDone] = useState(false);

  useEffect(() => {
    runChecks(sync)
      .then(() => runDatabaseChecks(sync, syncDrizzle, (name) => openDatabaseAsync(name)))
      .then(() => setIsDone(true))
      .catch((error: Error) => report(`FAILED: ${error.message}\n${error.stack}`));
  }, []);

  // The example renders too, with its own database.
  return isDone ? <Rendered /> : <Text>Checking</Text>;
}

function Rendered() {
  useEffect(() => report("PASSED"), []);
  return <Todos />;
}
