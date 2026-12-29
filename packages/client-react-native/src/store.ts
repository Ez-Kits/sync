/** A value that changes, for listeners and `useSyncExternalStore`. */
export class Store<T> {
  private readonly listeners = new Set<() => void>();

  constructor(private value: T) {}

  readonly get = (): T => this.value;

  set(value: T): void {
    this.value = value;
    for (const listener of this.listeners) listener();
  }

  protected get isWatched(): boolean {
    return this.listeners.size > 0;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    // Its own function, so that one listener can subscribe twice.
    const entry = () => listener();
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  };

  /** Calls `listener` with the value now, and after each change. */
  observe(listener: (value: T) => void): () => void {
    const unsubscribe = this.subscribe(() => listener(this.value));
    listener(this.value);
    return unsubscribe;
  }
}

export interface LiveResult<T> {
  /** The last result, also after a later read failed. */
  data: T | undefined;
  /** Nothing was read yet. */
  isPending: boolean;
  /** Why the last read failed. */
  error: Error | undefined;
}

/** A result that is read again after each change, while someone watches it. */
export class LiveStore<T> extends Store<LiveResult<T>> {
  private isReading = false;
  private isStale = false;

  constructor(
    private readonly read: () => Promise<T>,
    /** Keeps what did not change, so that lists only render the rows that did. */
    private readonly keep: (previous: T, next: T) => T,
    /** Called when the first one starts to watch, and when the last one stopped. */
    private readonly onWatched?: (isWatched: boolean) => void,
  ) {
    super({ data: undefined, isPending: true, error: undefined });
  }

  readonly watch = (listener: () => void): (() => void) => {
    const isFirst = !this.isWatched;
    const unsubscribe = this.subscribe(listener);
    if (isFirst) {
      this.onWatched?.(true);
      void this.refresh();
    }
    return () => {
      unsubscribe();
      if (!this.isWatched) this.onWatched?.(false);
    };
  };

  /** Read again. Changes during a read are caught by one more, however many there were. */
  async refresh(): Promise<void> {
    this.isStale = true;
    if (this.isReading) return;
    this.isReading = true;
    while (this.isStale && this.isWatched) {
      this.isStale = false;
      const { data, isPending, error } = this.get();
      try {
        const next = await this.read();
        const kept = isPending || data === undefined ? next : this.keep(data, next);
        if (isPending || error || kept !== data) {
          this.set({ data: kept, isPending: false, error: undefined });
        }
      } catch (reason) {
        this.set({ data, isPending: false, error: reason as Error });
      }
    }
    this.isReading = false;
  }

  /** Calls back with each result, and with each failure. */
  observeData(onData: (data: T) => void, onError?: (error: Error) => void): () => void {
    let last: LiveResult<T> | undefined;
    const report = () => {
      const result = this.get();
      if (result.isPending || result === last) return;
      last = result;
      if (result.error) onError?.(result.error);
      else onData(result.data as T);
    };
    const unsubscribe = this.watch(report);
    report();
    return unsubscribe;
  }
}

/** Keeps the result, or the rows in it, that a query gives again. */
export function keepSame<T>(previous: T, next: T): T {
  if (isSame(previous, next)) return previous;
  if (!Array.isArray(previous) || !Array.isArray(next)) return next;
  // By place: which rows belong together is only known to the query.
  return next.map((row, i) => (isSame(previous[i], row) ? (previous[i] as unknown) : row)) as T;
}

function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null || Array.isArray(value);
}

/** Whether two values of JSON are the same. */
export function isSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  // Query builders and other libraries also give dates and objects of classes.
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (!isPlain(a) || !isPlain(b)) return false;
  const [first, second] = [Object.entries(a), Object.entries(b)];
  return (
    Array.isArray(a) === Array.isArray(b) &&
    first.length === second.length &&
    first.every(([field, value]) => field in b && isSame(value, b[field as keyof typeof b]))
  );
}
