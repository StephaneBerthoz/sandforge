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
 * A failure's answer, as `failureAnswer` gives it, or as a clone that could
 * not type its target does, naming its orgs beside: nothing else. A run's own
 * refused summary gives no exit code.
 */
const jsonFailureSchema = z.strictObject({
  tool: z.string(),
  source: z.string().optional(),
  target: z.string().optional(),
  dryRun: z.boolean().optional(),
  elapsedMs: z.number().optional(),
  exitCode: z.number().int(),
  refused: z.strictObject({ code: z.string().min(1), message: z.string() }),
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
