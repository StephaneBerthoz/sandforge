/**
 * The product's own reasons to refuse a sweep, or what a sweep lists and
 * keeps: each a code with what it names, which a page words in its language,
 * and the English sentence the command line prints and `--json` carries. What
 * the org answered has no code of its own: it goes in a reason's `said`, or
 * is shown as it came.
 */

import type { ForgeRemovalLeftCount, ForgeSweepRefusalReason } from '@sandforge/shared';

/** A refusal as a listing or a result carries it: said in English, and its reasons. */
export interface SweepRefusal {
  refusal: string;
  refusalReasons: ForgeSweepRefusalReason[];
}

/** Records per object, as a sentence names them. */
function countsWords(counts: readonly ForgeRemovalLeftCount[]): string {
  return counts.map((count) => `${count.objectApiName}: ${count.count}`).join(', ');
}

/** A reason worded here: a gone journal is said by the run's history, with what takes the run back. */
export type SweepRefusalReason = Exclude<ForgeSweepRefusalReason, { code: 'idsGone' }>;

/** One reason in English. */
function wordsOf(reason: SweepRefusalReason): string {
  switch (reason.code) {
    case 'undatedRun':
      return (
        'The target did not date this run’s writes: the window its automation wrote in cannot be ' +
        'told, and nothing is swept.'
      );
    case 'userUntold':
      return (
        'The run created nothing, and none of the records it wrote over still says, in its ' +
        'window, who last modified it: the user it wrote as cannot be told, and nothing is swept.'
      );
    case 'severalUsers':
      return (
        `The run's records were created by ${reason.users} different users: whose records ` +
        'came with the run cannot be told, and nothing is swept.'
      );
    case 'userUnread':
      return `The user the run wrote as could not be read (${reason.said}): nothing is swept.`;
    case 'userGone':
      return (
        'The user the run wrote as could not be read: none of its records is left in the org or ' +
        `its recycle bin to tell it${reason.said ? ` (${reason.said})` : ''}. Nothing is swept.`
      );
    case 'guardBlocked':
      return `Operation blocked by Production Guard: ${reason.said}`;
    case 'declined':
      return 'Operation cancelled by user (confirmation declined).';
    case 'handWork':
      return (
        `The run's user created records in the run's window tied to nothing of the run, on objects ` +
        `people make by hand (${countsWords(reason.objects)}): hand work, likely, in the same ` +
        'span. They are left, and so is everything tied to nothing: what was made by hand could ' +
        'not be told from what the automation made.'
      );
    case 'otherRuns':
      return (
        `${reason.runs === 1 ? 'Another run' : `${reason.runs} other runs`} of this machine wrote ` +
        'to the target in this run’s window: what is tied to nothing of this run may be theirs, ' +
        'and is left.'
      );
    case 'otherMachines':
      return 'The runs of another machine, or of a CI, in the same window are not seen.';
    case 'lateOfAnotherRun':
      return (
        'A run of this machine whose records nothing here names (a Frozen load, a replay of a ' +
        'checkpoint, an Autopilot copy, a restore or a rewind; for a removal from a terminal, any ' +
        'run of the extension; for one from the extension, any run of a terminal) wrote to the ' +
        'target in this run’s window or in the quarter of an hour after it: what came late may be ' +
        'its, and is left. Delete by hand what the target’s automation made of it.'
      );
  }
}

/** The refusal of a sweep for `reasons`, said in their order. */
export function sweepRefusalOf(...reasons: SweepRefusalReason[]): SweepRefusal {
  return { refusal: reasons.map(wordsOf).join(' '), refusalReasons: reasons };
}
