/**
 * Cloud Firestore in memory: the parts that Ez Sync and its guides use. The
 * adapter from npm talks to this instead of Google, so a demo needs no account.
 */
type Data = Record<string, unknown>;

export class Timestamp {
  seconds: number;
  nanoseconds: number;
  constructor(seconds: number, nanoseconds: number) {
    this.seconds = seconds;
    this.nanoseconds = nanoseconds;
  }
  static fromMillis(milliseconds: number) {
    const seconds = Math.floor(milliseconds / 1000);
    return new Timestamp(seconds, Math.round((milliseconds - seconds * 1000) * 1e6));
  }
  static now() {
    return Timestamp.fromMillis(Date.now());
  }
  toMillis() {
    return this.seconds * 1000 + this.nanoseconds / 1e6;
  }
}

const SERVER_TIME = Symbol("serverTimestamp");
const DOCUMENT_ID = "__name__";
export const serverTimestamp = () => SERVER_TIME;
export const documentId = () => DOCUMENT_ID;

type Constraint =
  | { type: "orderBy"; field: string; direction: "asc" | "desc" }
  | { type: "limit"; count: number }
  | { type: "startAfter"; values: unknown[] };
export const orderBy = (field: string, direction: "asc" | "desc" = "asc"): Constraint => ({ type: "orderBy", field, direction });
export const limit = (count: number): Constraint => ({ type: "limit", count });
export const startAfter = (...values: unknown[]): Constraint => ({ type: "startAfter", values });

interface Write {
  path: string;
  id: string;
  before: Data | undefined;
  after: Data;
}
class Firestore {
  tables = new Map<string, Map<string, Data>>();
  listeners = new Set<() => void>();
  delay = 120;
  /** Security rules: says whether a write may go through. */
  rules = (_write: Write) => true;
  private clock = 0;

  table(path: string) {
    if (!this.tables.has(path)) this.tables.set(path, new Map());
    return this.tables.get(path)!;
  }
  /** What the Firebase console shows, and what it can do. */
  docs(path: string) {
    return [...this.table(path)].map(([id, data]) => ({ id, ...data }));
  }
  put(path: string, id: string, data: Data, merge = false) {
    this.write([{ ref: { db: this, path, id }, data, merge }]);
  }
  write(writes: { ref: Reference; data: Data; merge: boolean }[], checked = false) {
    // Two commits never get the same server time.
    this.clock = Math.max(Date.now(), this.clock + 1);
    const time = Timestamp.fromMillis(this.clock);
    const next = writes.map(({ ref, data, merge }) => {
      const before = this.table(ref.path).get(ref.id);
      const filled = Object.fromEntries(
        Object.entries(data).map(([key, value]) => [key, value === SERVER_TIME ? time : value]),
      );
      return { path: ref.path, id: ref.id, before, after: merge ? { ...before, ...filled } : filled };
    });
    if (checked && !next.every(this.rules))
      throw Object.assign(new Error("Missing or insufficient permissions."), {
        name: "FirebaseError",
        code: "permission-denied",
      });
    for (const { path, id, after } of next) this.table(path).set(id, after);
    for (const listener of [...this.listeners]) listener();
  }
}
export type { Firestore };

interface Reference {
  db: Firestore;
  path: string;
  id: string;
}
interface Source {
  db: Firestore;
  path: string;
  constraints: Constraint[];
}

const databases = new Map<string, Firestore>();
export function getFirestore(app: { name: string } = { name: "[DEFAULT]" }) {
  if (!databases.has(app.name)) databases.set(app.name, new Firestore());
  return databases.get(app.name)!;
}
export const collection = (db: Firestore, path: string): Source => ({ db, path, constraints: [] });
export const doc = (db: Firestore, path: string, id: string): Reference => ({ db, path, id });
export const query = (source: Source, ...more: Constraint[]): Source => ({
  ...source,
  constraints: [...source.constraints, ...more],
});

function snapshotOf(id: string, data: Data | undefined) {
  return {
    id,
    exists: () => data !== undefined,
    data: () => (data ? { ...data } : undefined),
    get: (field: string) => data?.[field],
    metadata: { hasPendingWrites: false, fromCache: false },
  };
}

const plain = (value: unknown) => (value instanceof Timestamp ? value.toMillis() : value) as number | string;
const compare = (a: unknown, b: unknown) => (plain(a) < plain(b) ? -1 : plain(a) > plain(b) ? 1 : 0);

function find({ db, path, constraints }: Source): [string, Data][] {
  const orders = constraints.filter((item) => item.type === "orderBy");
  const value = ([id, data]: [string, Data], field: string) => (field === DOCUMENT_ID ? id : data[field]);
  const inOrder = (a: unknown[], b: unknown[]) => {
    for (const [index, { direction }] of orders.entries()) {
      const result = index < b.length ? compare(a[index], b[index]) : 0;
      if (result !== 0) return direction === "asc" ? result : -result;
    }
    return 0;
  };
  const key = (entry: [string, Data]) => orders.map(({ field }) => value(entry, field));
  let found = [...db.table(path)]
    // As in Firestore, a document without the field is not in the result.
    .filter((entry) => key(entry).every((item) => item !== undefined))
    .sort((a, b) => inOrder(key(a), key(b)));
  for (const item of constraints) {
    if (item.type === "startAfter") found = found.filter((entry) => inOrder(key(entry), item.values) > 0);
    if (item.type === "limit") found = found.slice(0, item.count);
  }
  return found;
}

export function onSnapshot(source: Source, _options: object, next: (snapshot: unknown) => void) {
  let before = new Map<string, Data>();
  let first = true;
  const send = () => {
    const now = new Map(find(source));
    const changes = [
      ...[...now]
        .filter(([id, data]) => before.get(id) !== data)
        .map(([id, data]) => ({ type: before.has(id) ? "modified" : "added", doc: snapshotOf(id, data) })),
      ...[...before]
        .filter(([id]) => !now.has(id))
        .map(([id, data]) => ({ type: "removed", doc: snapshotOf(id, data) })),
    ];
    before = now;
    if (changes.length === 0 && !first) return;
    first = false;
    next({
      docs: [...now].map(([id, data]) => snapshotOf(id, data)),
      docChanges: () => changes,
      metadata: { fromCache: false, hasPendingWrites: false },
    });
  };
  source.db.listeners.add(send);
  const timer = setTimeout(send, source.db.delay);
  return () => {
    clearTimeout(timer);
    source.db.listeners.delete(send);
  };
}

const wait = (db: Firestore) => new Promise((done) => setTimeout(done, db.delay));

export function writeBatch(db: Firestore) {
  const writes: { ref: Reference; data: Data; merge: boolean }[] = [];
  return {
    set(ref: Reference, data: Data, { merge = false } = {}) {
      writes.push({ ref, data, merge });
    },
    async commit() {
      await wait(db);
      db.write(writes, true);
    },
  };
}
export async function getDocsFromServer(source: Source) {
  await wait(source.db);
  return { docs: find(source).map(([id, data]) => snapshotOf(id, data)) };
}
export async function getCountFromServer(source: Source) {
  await wait(source.db);
  return { data: () => ({ count: find(source).length }) };
}
export async function getDocFromServer({ db, path, id }: Reference) {
  await wait(db);
  return snapshotOf(id, db.table(path).get(id));
}
