/**
 * The answer of a failure a script printed no JSON for, read back: what the
 * MCP server reads as it read a `refused (CODE): …` line before such a
 * failure had an answer.
 *
 * Apart from `jsonFailure.ts`, which writes the answer and which every
 * script and the dispatcher load as they start: zod is loaded by whoever
 * reads it, never by a command line's start.
 */

import { z } from 'zod';
import type { JsonFailure } from './jsonFailure.js';

/**
 * A failure's answer, as `failureAnswer` gives it: its exit code, its refusal
 * and, of a run that had written before the error, what it had done, whose
 * result is then a failure's. A run's own refused summary gives no exit code.
 */
const jsonFailureSchema = z.looseObject({
  tool: z.string(),
  exitCode: z.number().int(),
  refused: z.strictObject({
    code: z.string().min(1),
    message: z.string(),
    retryAt: z.string().optional(),
  }),
  result: z.looseObject({ status: z.literal('failure') }).optional(),
});

/**
 * The refusal a script's `--json` answer carries when the answer is that of
 * a failure it printed no JSON for; nothing for any other answer, a run's
 * own refused summary included.
 */
export function refusalOfFailure(raw: unknown): JsonFailure['refused'] | undefined {
  const read = jsonFailureSchema.safeParse(raw);
  return read.success ? read.data.refused : undefined;
}

/** What the answer of a run an error ended names of what it had written. */
const wroteSchema = z.union([
  z.looseObject({ error: z.string().min(1), journal: z.string().min(1) }),
  z.looseObject({ refused: z.looseObject({}), runFile: z.string().min(1) }),
]);

/**
 * Whether `answer` is that of a run an error ended once it had written: a
 * clone's says the error beside its journal, a seed's failure its refusal
 * beside its run file.
 */
export function wroteBeforeAnError(answer: unknown): boolean {
  return wroteSchema.safeParse(answer).success;
}
