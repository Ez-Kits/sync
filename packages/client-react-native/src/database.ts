import { answerWith, type EngineRequest } from "./bridge.ts";
import { toError } from "./errors.ts";
import type { StepResult } from "./messages.ts";
import type { DatabaseAdapter } from "./types.ts";

/** Runs one of the engine's transactions in the app's own database. */
export function runTransaction(adapter: DatabaseAdapter, request: EngineRequest): Promise<void> {
  return answerWith(request, () =>
    adapter.transaction(async (transaction) => {
      let last: StepResult = {};
      for (;;) {
        const step = await request.step(last);
        if (!step) return;
        const { sql, arguments: args, returnsRows } = step;
        try {
          if (returnsRows) last = { rows: await transaction.query(sql, args) };
          else {
            await transaction.execute(sql, args);
            last = { rows: [] };
          }
        } catch (error) {
          // The engine then says to roll back.
          last = { error: toError(error).message };
        }
      }
    }),
  );
}
