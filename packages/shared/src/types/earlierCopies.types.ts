import type { ApiName, ISODateString } from './common.types.js';

/** What one earlier run left in the target of the records a run is about to write. */
export interface EarlierRunCopies {
  /** When the run that created them started. */
  startedAt: ISODateString;
  /** Per object, how many of its records are still in the target, in the order the run writes them. */
  objects: Array<{ objectApiName: ApiName; count: number }>;
  /**
   * Per object, how many of the records it sent no answer came for: those of a
   * call that broke once it was out, or of a Bulk API job never read back. The
   * target may hold them, under ids nothing keeps, and `objects` counts none.
   * Absent when it left none so.
   */
  mayHold?: Array<{ objectApiName: ApiName; count: number }>;
  /** The command that deletes that run's records, its preview first. Absent when none does. */
  takeBack?: string;
  /** Why the target could not be asked which are still there: the counts are then what that run kept. */
  unread?: string;
}

/**
 * What earlier runs between the same two orgs created that is still in the
 * target, as a run about to write the same records meets it: written, they
 * are there twice. Counts, objects and dates alone, never an id. What the
 * last of those runs left stands on it, what the others left in `olderRuns`.
 */
export interface EarlierCopies extends EarlierRunCopies {
  /**
   * Whether records the run was asked to copy are among them, and not only
   * records that come with those — a product two opportunities name: asked
   * about before the first write when true, said when false.
   */
  asked: boolean;
  /**
   * The runs before that one told besides, the newest first: one whose copies
   * are in the target where the last only sent records it got no answer for,
   * and one that left, or may have left, records asked for where the last left
   * none of them. Absent when that one says it all.
   */
  olderRuns?: EarlierRunCopies[];
}

/**
 * What earlier runs kept and could not be read as a run was about to write:
 * whether one of them already copied its records is not known then.
 */
export interface EarlierRunsUnread {
  /** The file of a run, or the runs' folder when it was the folder, or more than one of its files. */
  path: string;
  /** Why, as the system says it. */
  reason: string;
}
