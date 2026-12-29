import type { ChangeEvent } from "./types.ts";

/**
 * The server refused writes for good, such as by its rules. Throw it from `SyncAdapter.push`. The
 * client finds out which ones, and sets those aside. Any other error sends them again later.
 */
export class PushRejectedError extends Error {
  override readonly name = "PushRejectedError";
  readonly permanent = true;
  constructor(message = "The server refused the push.", options?: ErrorOptions) {
    super(message, options);
  }
}

/**
 * Another device changed records first, on a server that keeps revisions. Throw it from
 * `SyncAdapter.push` with what the server has now, each event with its `rev`.
 */
export class PushConflictError extends Error {
  override readonly name = "PushConflictError";
  constructor(
    readonly events: ChangeEvent[],
    message = "Another device changed these records first.",
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}
