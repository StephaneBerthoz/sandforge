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
import { FAILED_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { NO_TERMINAL_EXIT } from './prompt.js';

/** The flags by which a command says what its run would do, and does nothing. */
const SAYS_ONLY: ReadonlySet<string> = new Set(['--dry-run', '--preview', '--estimate']);

/** The list of a sweep, which ends as the sweep would and is refused as itself. */
const LISTS = '--sweep-list';

const said = z.array(z.unknown()).min(1);

/** What a refusal keeps a report from being: the call's own, or an error it stopped on. */
const NOT_THROUGH = { refused: z.undefined().optional(), error: z.undefined().optional() };

/** A report that names what would refuse the run. */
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

/** A report of an act that nothing refuses, and that would do nothing but fail. */
const changesNothingSchema = z.union([
  // An emptying, a rewind; the undo of an emptying, which says it in its preview.
  z.object({ ...NOT_THROUGH, wouldEnd: z.literal('failure') }),
  z.object({ ...NOT_THROUGH, preview: z.object({ wouldEnd: z.literal('failure') }) }),
]);

const WOULD_BE_REFUSED_WORDS =
  'read through, nothing written: the run it is of would be refused, for each reason said below';

const WOULD_FAIL_WORDS =
  'read through, nothing written: the run it is of would fail and write no record, for each ' +
  'reason said below';

/**
 * What it says where nothing refuses that act, and it would do nothing but
 * fail. Told of a refusal, an agent looks for the parameter that lifts it, and
 * there is none.
 */
const WOULD_CHANGE_NOTHING_WORDS =
  'read through, nothing written: nothing refuses the run it is of, but it would change nothing ' +
  'in the org and end in failure, each record it would leave said below with why';

/** What it says where nothing refuses that run, and it would leave records: none was yet. */
const WOULD_LEAVE_WORDS =
  'read through, nothing written: the run it is of would leave records, or could not check them, ' +
  'each said with why';

/**
 * What the exit line of a call says, in the place of a failure's, when it went
 * through and its answer says the run it is of would be refused, would lose
 * every record or would leave some: the call answers a report and no error.
 * Nothing for any other.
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
  const saysOnly = run.args.some((word) => SAYS_ONLY.has(word));
  if (code === PARTIAL_EXIT) {
    return saysOnly || run.args.includes(LISTS) ? WOULD_LEAVE_WORDS : undefined;
  }
  if (code !== FAILED_EXIT || !saysOnly) return undefined;
  if (refusedSchema.safeParse(answer).success) return WOULD_BE_REFUSED_WORDS;
  if (changesNothingSchema.safeParse(answer).success) return WOULD_CHANGE_NOTHING_WORDS;
  return failingSchema.safeParse(answer).success ? WOULD_FAIL_WORDS : undefined;
}
