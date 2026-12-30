import type { ISODateString } from './common.types.js';

/**
 * Why no resume carries a masking that stopped on, whatever is asked:
 *
 * - `rulesChanged`: its template's rules are no longer those it was given;
 * - `templateGone`: its template is no longer kept;
 * - `noPlace`: nothing kept of it says where it stopped;
 * - `snapshotGone`: the backup of what it was masking, which its resume reads,
 *   is not kept: its retention removed it, or nothing says it took one.
 */
export type MaskingNotResumed =
  | 'rulesChanged'
  | 'templateGone'
  | 'noPlace'
  | 'snapshotGone'
  | 'otherOrg';

/**
 * The records of the call a masking stopped during, which got no answer: the
 * org may be running it still, or may have run it.
 */
export interface MaskingUnanswered {
  records: number;
  /**
   * When its longest call is over: until then, the org may still mask them.
   * Absent once it is, when the org may have masked them.
   */
  until?: ISODateString;
  /** Set when a backup kept on this machine holds their values from before. */
  inBackup?: true;
}

/**
 * A masking of an org that stopped before its end, or went to it and left
 * records the org refused. It waits for its resume, or to be given up,
 * whatever other masking ended since: one of other objects, or of another
 * filter, changes nothing of it. Names and counts, and the filter its user
 * typed.
 */
export interface MaskingWaiting {
  /** What names it, in a resume as in its giving up: its run, the first one of those that carried it on. */
  id: string;
  /** Of a run in slices, its set, which names it too. */
  setId?: string;
  templateId: string;
  /** Absent when the template is no longer kept. */
  templateName?: string;
  /** The objects it addresses; empty when nothing kept of it says them. */
  objects: string[];
  /** The filter it holds its records to; absent for none. */
  where?: string;
  /** Set when an earlier version ran it, and nothing kept of it says whether it was held to a filter. */
  filterUnknown?: true;
  /** When it stopped. */
  stoppedAt?: ISODateString;
  /** The last time it is known to have run, of one killed that did not say when it stopped. */
  stoppedAfter?: ISODateString;
  /** How many records it left with their values; absent when it is not known. */
  left?: number;
  /**
   * Of one asked to delete the field history of what it masks, the records it
   * masked whose history and posts it had still to delete. Absent when none.
   */
  historyOf?: number;
  /** Of those {@link left}, the records of the call it stopped during; absent when the org answered each of its calls. */
  unanswered?: MaskingUnanswered;
  /** Set while a run of it still writes: it has not stopped, and is not given up. */
  goesOn?: true;
  /**
   * Set when it read every record to its end: it did not stop. What it left is
   * what the org refused, what came while it ran, or the history the org would
   * not let it read; {@link stoppedAt} is when it ended.
   */
  wentToEnd?: true;
  /** What a run is asked for to carry it on: the objects named, none for its template's, and the filter. */
  resume?: { objects?: string[]; where?: string };
  /** Why {@link resume} is absent, when it does not go on. */
  notResumed?: MaskingNotResumed;
}
