// What JSON has no form for travels to the plugin as an object with one key.
// `crates/tauri-plugin-ezsync/src/value.rs` is the other side.

/** A statement parameter, as the plugin reads it. */
export function encodeValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "bigint") return { int: value.toString() };
  if (value === Infinity || value === -Infinity) return { real: String(value) };
  if (value instanceof ArrayBuffer) return { blob: [...new Uint8Array(value)] };
  if (ArrayBuffer.isView(value)) {
    return { blob: [...new Uint8Array(value.buffer, value.byteOffset, value.byteLength)] };
  }
  return value;
}

type Encoded = { blob: number[] } | { real: string };

/** A cell of a result row. Whole numbers past 2^53 lose precision, as in the other engines. */
export function decodeValue(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const encoded = value as Encoded;
  return "blob" in encoded ? Uint8Array.from(encoded.blob) : Number(encoded.real);
}
