import { expect, test } from "vite-plus/test";
import { decodeValue, encodeValue } from "../guest-js/values";

test.each([
  [undefined, null],
  [null, null],
  [1.5, 1.5],
  ["text", "text"],
  [true, true],
  [2n ** 60n, { int: "1152921504606846976" }],
  [Infinity, { real: "Infinity" }],
  [-Infinity, { real: "-Infinity" }],
  [Uint8Array.of(1, 2), { blob: [1, 2] }],
  [new DataView(Uint8Array.of(1, 2, 3, 4).buffer, 1, 2), { blob: [2, 3] }],
  [Uint8Array.of(5).buffer, { blob: [5] }],
])("sends %s as %j", (value, encoded) => {
  expect(encodeValue(value)).toEqual(encoded);
});

test.each([
  [null, null],
  [1.5, 1.5],
  ["text", "text"],
  [{ real: "Infinity" }, Infinity],
  [{ real: "-Infinity" }, -Infinity],
  [{ blob: [1, 2] }, Uint8Array.of(1, 2)],
])("reads %j as %s", (encoded, value) => {
  expect(decodeValue(encoded)).toEqual(value);
});
