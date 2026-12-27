/** A value better-sqlite3 can bind. */
type SqlValue = null | number | bigint | string | Uint8Array;

/** Strings, quoted names and comments (skipped), or a `?` parameter with its number, if any. */
const TOKENS = /'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\?(\d*)/g;

function toSqlValue(value: unknown): SqlValue {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value as SqlValue;
}

/**
 * The arguments that bind `params` by position. better-sqlite3 takes the values of `?` from an
 * array, but treats `?1` as a parameter named `1`, which it takes from an object.
 */
export function bindArguments(sql: string, params: readonly unknown[]): unknown[] {
  const values = params.map(toSqlValue);
  const numbered: Record<string, SqlValue> = {};
  const named = new Set<number>();
  let last = 0;
  for (const [token, digits] of sql.matchAll(TOKENS)) {
    if (!token.startsWith("?")) continue;
    // As in SQLite, a plain `?` is one past the largest number so far.
    const index = digits ? Number(digits) : last + 1;
    last = Math.max(last, index);
    if (!digits) continue;
    named.add(index);
    if (index <= values.length) numbered[digits] = values[index - 1]!;
  }
  if (named.size === 0) return [values];
  return [values.filter((_, position) => !named.has(position + 1)), numbered];
}
