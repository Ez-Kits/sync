/** Puts the guide's components on one page. */
import { type ComponentType, useState } from "react";
import OpenTodos from "../../read-data-with-uselivequery/src/example";
import SyncLine from "../../show-pending-writes/src/example";
import { RoleBadge, SyncBadge } from "../../show-sync-status-and-role/src/example";
import SyncController from "../../start-sync/src/example";
import AddTodo from "../../write-data/src/example";

export function App() {
  const [search, setSearch] = useState("");
  const [syncs, setSyncs] = useState(true);
  return (
    <div className="app">
      {syncs && <SyncController />}
      <div className="row">
        <AddTodo />
        <button type="button" onClick={() => setSyncs(!syncs)}>
          {syncs ? "Stop sync" : "Start sync"}
        </button>
        <SyncBadge /> <SyncLine /> <RoleBadge />
      </div>
      <label className="field">
        Search
        <input value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      <OpenTodos search={search} />
    </div>
  );
}

/** What the guide leaves to the reader. */
export const Spinner: ComponentType = () => <p>Waiting for the first rows…</p>;
export const Onboarding: ComponentType = () => <p>Nothing on the server yet.</p>;
