/**
 * Whether a call that says what a run would do, and does nothing, went
 * through and says that run would be refused, or would do nothing but fail.
 *
 * Its command ends on 1, as the run would, a pipeline's plan on 2, so that a
 * job which chains the two stops there. The tool has not failed: its answer
 * is the whole report, and a client told of an error may stop before it reads
 * what is refused, and which parameter lifts it. A dry run that was refused
 * itself, or that stopped on an error, is one: it says `refused` or `error`,
 * and has no report to read.
 */

import { z } from 'zod';
import { FAILED_EXIT } from './exitCodes.js';
import { NO_TERMINAL_EXIT } from './prompt.js';

/** The flags by which a command says what its run would do, and does nothing. */
const SAYS_ONLY: ReadonlySet<string> = new Set(['--dry-run', '--preview', '--estimate']);

const said = z.array(z.unknown()).min(1);

/** What a refusal keeps a report from being: the call's own, or an error it stopped on. */
const NOT_THROUGH = { refused: z.undefined().optional(), error: z.undefined().optional() };

const refusedSchema = z.union([
  // A clone, a seed, an emptying; the preview of a removal, a replay.
  z.object({ ...NOT_THROUGH, wouldBeRefused: said }),
  z.object({ ...NOT_THROUGH, refusals: said }),
  // A checkpoint's estimate, which says the mode it read for beside the refusal of its take.
  z.object({ ...NOT_THROUGH, mode: z.string(), refusal: z.object({ code: z.string() }) }),
]);

/**
 * A pipeline's plan that checked its steps, and its refusals. A file that does
 * not read, or an org it names that is not reached, leaves them unchecked:
 * the plan could not be made, and its call has failed.
 */
const planSchema = z.object({ ...NOT_THROUGH, steps: said, refusals: said });

/**
 * A dry run that planned its records and would lose every one, as a seed that
 * leaves empty a field the org requires: nothing refuses its run before it
 * writes, and `wouldBeRefused` stays out of it. A clone that could not read
 * an object of its source counts records lost too, but has no whole report.
 */
const failingSchema = z.object({
  ...NOT_THROUGH,
  dryRun: z.literal(true),
  result: z.union([
    z.object({
      objectResults: z
        .array(z.object({ recordsFailed: z.number() }))
        .refine((objects) => objects.some(({ recordsFailed }) => recordsFailed > 0)),
    }),
    z.object({ failedCount: z.number().positive(), failedReads: z.array(z.unknown()).max(0) }),
  ]),
});

const WOULD_BE_REFUSED_WORDS =
  'read through, nothing written: the run it is of would be refused, for each reason said below';

const WOULD_FAIL_WORDS =
  'read through, nothing written: the run it is of would fail and write no record, for each ' +
  'reason said below';

/**
 * What the exit line of a call says, in the place of a failure's, when it went
 * through and its answer says the run it is of would be refused, or would
 * lose every record: the call answers a report and no error. Nothing for any
 * other.
 *
 * @param run - The script and the line the call ran.
 * @param code - The code it ended on: one stopped part way is no report.
 * @param answer - The JSON the script printed.
 */
export function readThroughWords(
  run: { script: string; args: readonly string[] },
  code: number,
  answer: unknown,
): string | undefined {
  if (run.script === 'sandforge-pipeline') {
    const planned = run.args[0] === 'plan' && code === NO_TERMINAL_EXIT;
    return planned && planSchema.safeParse(answer).success ? WOULD_BE_REFUSED_WORDS : undefined;
  }
  if (code !== FAILED_EXIT || !run.args.some((word) => SAYS_ONLY.has(word))) return undefined;
  if (refusedSchema.safeParse(answer).success) return WOULD_BE_REFUSED_WORDS;
  return failingSchema.safeParse(answer).success ? WOULD_FAIL_WORDS : undefined;
}
