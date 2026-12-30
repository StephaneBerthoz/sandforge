/**
 * The product's own reasons to refuse a sweep, or what a sweep lists and
 * keeps: each a code with what it names, which a page words in its language,
 * and the English sentence the command line prints and `--json` carries. What
 * the org answered has no code of its own: it goes in a reason's `said`, or
 * is shown as it came.
 */

import type { ForgeSweepRefusalReason, ForgeUnendedRun } from '@sandforge/shared';
import { handWorkCounts, mayBeOfCalls } from './handWorkOfCalls.js';

/** A refusal as a listing or a result carries it: said in English, and its reasons. */
export interface SweepRefusal {
  refusal: string;
  refusalReasons: ForgeSweepRefusalReason[];
}

/** A reason worded here: a gone journal is said by the run's history, with what takes the run back. */
export type SweepRefusalReason = Exclude<ForgeSweepRefusalReason, { code: 'idsGone' }>;

/** What a run does, by its action in the audit trail, as a sentence begins with it. */
const RUN_WORDS: Readonly<Record<string, string>> = {
  anonymize_execute: 'A masking',
  autopilot_execute: 'An Autopilot copy',
  backup_restore: 'A restore',
  checkpoint_replay: 'A replay of a checkpoint',
  checkpoint_rewind: 'A rewind',
  checkpoint_undo: 'An undo of a rewind',
  forge_execute: 'A clone',
  frozen_load: 'A Frozen load',
  realtime_sync: 'A Real-Time session',
  seed_clone: 'A clone of a record in Seed',
  seed_csv_import: 'A CSV import',
  seed_execute: 'A seed',
  subject_erase: 'The erasure of a person',
  sync_execute: 'A Sync run',
};

/** What a run does, in the middle of a sentence: `a CSV import`; `a run` when nothing says. */
export function runWords(action: string | undefined): string {
  const words = (action !== undefined ? RUN_WORDS[action] : undefined) ?? 'A run';
  return `${words.charAt(0).toLowerCase()}${words.slice(1)}`;
}

/** A date as a sentence says it, to the minute: `2026-12-29 13:21 UTC`. */
export function minuteOf(at: string): string {
  return `${at.slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * The runs beside this one that never said they ended, each named with when
 * it began and up to when it counts: said to have written in the run's window
 * and no more, a restore killed half an hour before it began refused each
 * sweep of the day, and nothing told which run it was, nor until when.
 */
function unendedWords(unended: readonly ForgeUnendedRun[] = []): string {
  return unended
    .map(({ action, begunAt, countedTo, stopped, finishedAt }) => {
      const run = `${RUN_WORDS[action] ?? `A run (${action})`} begun at ${minuteOf(begunAt)}`;
      if (finishedAt !== undefined) {
        return (
          ` ${run} was stopped part way, and a later one finished it at ${minuteOf(finishedAt)}: ` +
          `it counts up to ${minuteOf(countedTo)}, when its last call may still have written.`
        );
      }
      return stopped
        ? ` ${run} was stopped before it said it had ended: it counts up to ${minuteOf(countedTo)}, ` +
            'when it may still have written.'
        : ` ${run} has not said it ended: it may write still, and counts up to ` +
            `${minuteOf(countedTo)} at most.`;
    })
    .join('');
}

/** One reason in English. */
function wordsOf(reason: SweepRefusalReason): string {
  switch (reason.code) {
    case 'undatedRun':
      return (
        'The target did not date this run’s writes: the window its automation wrote in cannot be ' +
        'told, and the sweep deletes nothing.'
      );
    case 'userUntold':
      return (
        'The run created nothing, and none of the records it wrote over still says, in its ' +
        'window, who last modified it: the user it wrote as cannot be told, and the sweep deletes nothing.'
      );
    case 'severalUsers':
      return (
        `The run's records were created by ${reason.users} different users: whose records ` +
        'came with the run cannot be told, and the sweep deletes nothing.'
      );
    case 'userUnread':
      return `The user the run wrote as could not be read (${reason.said}): the sweep deletes nothing.`;
    case 'userGone':
      return (
        'The user the run wrote as could not be read: none of its records is left in the org or ' +
        `its recycle bin to tell it${reason.said ? ` (${reason.said})` : ''}. The sweep deletes nothing.`
      );
    case 'guardBlocked':
      return `Operation blocked by Production Guard: ${reason.said}`;
    case 'declined':
      return 'Operation cancelled by user (confirmation declined).';
    case 'handWork':
      return (
        `The run's user created records in the run's window tied to nothing of the run, on objects ` +
        `people make by hand (${handWorkCounts(reason.objects)}): ` +
        (mayBeOfCalls(reason.objects)
          ? 'hand work, or what the run wrote in a call no answer came for. They are left, and so ' +
            'is everything tied to nothing: nothing in the org tells one from the other.'
          : 'hand work, likely, in the same span. They are left, and so is everything tied to ' +
            'nothing: what was made by hand could not be told from what the automation made.')
      );
    case 'otherRuns':
      return (
        `${reason.runs === 1 ? 'Another run' : `${reason.runs} other runs`} of this machine wrote ` +
        'to the target in this run’s window: what is tied to nothing of this run may be theirs, ' +
        'and is left.' +
        unendedWords(reason.unended) +
        (reason.unended ? ' Delete by hand, of what is left, what is this run’s.' : '')
      );
    case 'otherMachines':
      return 'The runs of another machine, or of a CI, in the same window are not seen.';
    case 'lateOfAnotherRun':
      return (
        'A run of this machine whose records nothing here names (a Frozen load, a replay of a ' +
        'checkpoint, an Autopilot copy, a restore or a rewind; a run one of whose calls got no ' +
        'answer; for a removal from a terminal, any run of the extension; for one from the ' +
        'extension, any run of a terminal) wrote to the ' +
        'target in this run’s window or in the quarter of an hour after it: what came late may be ' +
        'its, and is left. Delete by hand what the target’s automation made of it.' +
        unendedWords(reason.unended)
      );
  }
}

/** The refusal of a sweep for `reasons`, said in their order. */
export function sweepRefusalOf(...reasons: SweepRefusalReason[]): SweepRefusal {
  return { refusal: reasons.map(wordsOf).join(' '), refusalReasons: reasons };
}
