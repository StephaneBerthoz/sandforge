/**
 * What `sandforge dataops anonymize` says of the last masking run when it
 * stopped short: why no resume carries it on, what a resume leaves that a run
 * would mask today, and the question asked before it is given up.
 */

import type { DataOpsAnonymizeCoverageResponse } from '@sandforge/shared';

import type { MaskingStopped } from '../src/modules/dataops/maskingWriteAhead.js';
import { NOTHING_TO_RESUME } from '../src/modules/dataops/resumeOffer.js';
import { stoppedWhen } from '../src/modules/dataops/stoppedRun.js';
import type { RunRefusal } from './runRefused.js';

/** What a coverage says of the last run, and of the set of slices left open. */
export type CoveredLastRun = Partial<
  Pick<
    DataOpsAnonymizeCoverageResponse['payload'],
    'checkpoint' | 'resumeRefused' | 'resumeRefusedCode' | 'stoppedRun' | 'sliceSet'
  >
>;

/**
 * Why a resume finds nothing to carry on, under the code it is refused with:
 * a set of slices open for another request; what the handler read of the last
 * run, when it says that where the store holds it stopped is not where the org
 * stands, or that the org would refuse the resume; a run that stopped and was
 * asked for something else; or no run that stopped.
 */
export function resumeRefusal(
  coverage: CoveredLastRun,
  of: { org: string; storeDir: string },
): RunRefusal {
  const { sliceSet, resumeRefused, stoppedRun } = coverage;
  if (resumeRefused !== undefined) {
    return { code: coverage.resumeRefusedCode ?? NOTHING_TO_RESUME, message: resumeRefused };
  }
  if (sliceSet !== undefined) {
    return {
      code: NOTHING_TO_RESUME,
      message:
        `There is nothing to resume for this object and filter: set ${sliceSet.setId} of this ` +
        `template is open on ${of.org}, its run given another object or filter. Its own ` +
        'line with --resume masks the rest, and --abandon gives it up.',
    };
  }
  if (stoppedRun !== undefined) {
    return {
      code: NOTHING_TO_RESUME,
      message:
        `There is nothing to resume for this object, filter and rules: run ${stoppedRun.id} of ` +
        `this template, which stopped ${stoppedRun.rebuilt ? 'after' : 'at'} ` +
        `${stoppedRun.savedAt}, was given others. Its own line ` +
        'with --resume carries it on while the rules are those it was given, --abandon gives ' +
        'it up, and this line without --resume masks every record it selects.',
    };
  }
  return {
    code: NOTHING_TO_RESUME,
    message:
      'There is nothing to resume: no run of this template, object and filter stopped short ' +
      `in ${of.storeDir}.`,
  };
}

/**
 * What a resume of the automatic template leaves as it is: the personal
 * fields the org gives now that the run which stopped did not mask, so did
 * not keep the values of. None for a template of its own rules.
 */
export function recognizedSinceLines(checkpoint: CoveredLastRun['checkpoint']): string[] {
  const fields = checkpoint?.recognizedSince ?? [];
  const lines: string[] = [];
  if (fields.length > 0) {
    lines.push(
      `    left as they are by a resume, personal in the org since that run began: ` +
        `${fields.join(', ')}. The same line without --resume masks them, on every record`,
    );
  }
  if (checkpoint?.recognizedSinceUnread !== undefined) {
    lines.push(
      '    whether the org has personal fields that run did not mask is not known: ' +
        checkpoint.recognizedSinceUnread,
    );
  }
  return lines;
}

/**
 * When the run a resume carries on stopped, after "stopped". Killed, it left
 * no time but one it was seen at, the one it began at at worst: its place,
 * made again, is dated by it, and said as the time it stopped it was wrong.
 */
export function resumedStoppedWhen({
  savedAt,
  rebuilt,
}: Pick<NonNullable<CoveredLastRun['checkpoint']>, 'savedAt' | 'rebuilt'>): string {
  return `${rebuilt ? 'after' : 'at'} ${savedAt}`;
}

/** What is asked before the last run of a template is given up: undefined when none stopped. */
export function giveUpQuestion(
  kept: MaskingStopped,
  templateName: string,
  org: string,
): string | undefined {
  const { stopped } = kept;
  if (!stopped) return undefined;
  const when = stoppedWhen(stopped);
  const run =
    stopped.runId === undefined
      ? `what was kept of the last masking run of ${templateName} on ${org}, which does not read`
      : `run ${stopped.runId} of ${templateName} on ${org}` +
        (when !== undefined ? `, stopped ${when}` : '');
  return (
    `Give up ${run}? No resume carries it on; what it masked stays masked, and the records it ` +
    'left keep their values until a run masks them. Nothing is written to the org.'
  );
}
