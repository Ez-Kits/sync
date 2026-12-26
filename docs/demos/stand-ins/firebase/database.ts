/**
 * The Realtime Database in memory: the parts that Ez Sync and its guides use.
 */
type Tree = { [key: string]: unknown };
const SERVER_TIME = { ".sv": "timestamp" };
export const serverTimestamp = () => SERVER_TIME;

class Database {
  root: Tree = {};
  listeners = new Set<() => void>();
  delay = 120;
  /** Security rules: says whether a write to this path may go through. */
  rules = (_path: string, _value: unknown) => true;

  read(path: string): unknown {
    let node: unknown = this.root;
    for (const key of split(path)) node = (node as Tree | undefined)?.[key];
    return node ?? null;
  }
  /** Every write goes through, or none of them. */
  write(values: Tree) {
    const next = structuredClone(this.root);
    for (const [path, value] of Object.entries(values)) {
      const keys = split(path);
      const last = keys.pop()!;
      let node = next;
      for (const key of keys) node = (node[key] ??= {}) as Tree;
      if (value === null) delete node[last];
      else node[last] = filled(value);
    }
    this.root = next;
    for (const listener of [...this.listeners]) listener();
  }
}
const split = (path: string) => path.split("/").filter(Boolean);
function filled(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (".sv" in value) return Date.now();
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, filled(item)]));
}

const databases = new Map<string, Database>();
export function getDatabase(app: { name: string } = { name: "[DEFAULT]" }) {
  if (!databases.has(app.name)) databases.set(app.name, new Database());
  return databases.get(app.name)!;
}

type Constraint =
  | { type: "order"; child: string }
  | { type: "startAt"; value: unknown }
  | { type: "last"; count: number };
interface Reference {
  db: Database;
  path: string;
  constraints: Constraint[];
}
export const ref = (db: Database, path = ""): Reference => ({ db, path, constraints: [] });
export const query = (from: Reference, ...more: Constraint[]): Reference => ({
  ...from,
  constraints: [...from.constraints, ...more],
});
export const orderByChild = (child: string): Constraint => ({ type: "order", child });
export const startAt = (value: unknown): Constraint => ({ type: "startAt", value });
export const limitToLast = (count: number): Constraint => ({ type: "last", count });

function children({ db, path, constraints }: Reference): [string, unknown][] {
  const value = db.read(path);
  if (typeof value !== "object" || value === null) return [];
  const child = constraints.find((item) => item.type === "order")?.child;
  const by = ([key, item]: [string, unknown]) =>
    child ? ((item as Tree)[child] as number) ?? Number.NEGATIVE_INFINITY : key;
  let found = Object.entries(value).sort((a, b) => (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
  for (const item of constraints) {
    if (item.type === "startAt") found = found.filter((entry) => by(entry) >= (item.value as number));
    if (item.type === "last") found = found.slice(-item.count);
  }
  return found;
}

function snapshotOf(key: string | null, value: unknown, entries: [string, unknown][] = []) {
  return {
    key,
    val: () => value ?? null,
    exists: () => value !== null && value !== undefined,
    forEach(visit: (child: unknown) => void) {
      for (const [name, item] of entries) visit(snapshotOf(name, item));
    },
  };
}
const whole = (from: Reference) =>
  snapshotOf(split(from.path).at(-1) ?? null, from.db.read(from.path), children(from));

function onChild(from: Reference, kind: "added" | "changed" | "removed", next: (snapshot: unknown) => void) {
  let before = new Map<string, string>();
  const send = () => {
    const now = new Map(children(from).map(([key, value]) => [key, JSON.stringify(value)]));
    const old = before;
    before = now;
    for (const [key, value] of kind === "removed" ? old : now) {
      const was = old.get(key);
      const send =
        kind === "added" ? was === undefined
        : kind === "changed" ? was !== undefined && was !== value
        : !now.has(key);
      if (send) next(snapshotOf(key, JSON.parse(value)));
    }
  };
  from.db.listeners.add(send);
  const timer = setTimeout(send, from.db.delay);
  return () => {
    clearTimeout(timer);
    from.db.listeners.delete(send);
  };
}
type Next = (snapshot: unknown) => void;
export const onChildAdded = (from: Reference, next: Next) => onChild(from, "added", next);
export const onChildChanged = (from: Reference, next: Next) => onChild(from, "changed", next);
export const onChildRemoved = (from: Reference, next: Next) => onChild(from, "removed", next);

export function onValue(from: Reference, next: Next) {
  const timer = setTimeout(() => next(whole(from)), from.db.delay + 10);
  return () => clearTimeout(timer);
}
export async function get(from: Reference) {
  await new Promise((done) => setTimeout(done, from.db.delay));
  return whole(from);
}
export async function update(from: Reference, values: Tree) {
  await new Promise((done) => setTimeout(done, from.db.delay));
  const paths = Object.fromEntries(
    Object.entries(values).map(([path, value]) => [`${from.path}/${path}`, value]),
  );
  for (const [path, value] of Object.entries(paths))
    if (!from.db.rules(path, value))
      throw Object.assign(new Error("PERMISSION_DENIED: Permission denied"), { code: "PERMISSION_DENIED" });
  from.db.write(paths);
}
