/**
 * What a clone that stopped part way is taken up from: the entry of its last
 * part, and what its journal says of how it was set up and how it ended; or
 * why it is not taken up.
 *
 * Every reason had one code, and the page one explanation for them all, the
 * run another window still wrote and the run whose records were deleted
 * alike, with every way out to choose from. Each has its own: what lifts one
 * writes the records a second time under another.
 */
import {
  forgeCutInItsLine,
  forgeWentOnSince,
  type ForgeExecutionResult,
  type ForgeRewoundOf,
  type ForgeRunWriting,
} from '@sandforge/shared';

import type {
  ForgeRunJournal,
  ForgeRunJournalRead,
  ForgeRunResumeHead,
} from './ForgeRunJournal.js';
import type { JournalBusy } from './journalBusy.js';
import { ONCE_ITS_RECORDS_WENT, takenOn } from './runToRetry.js';

/** The head of a journal that says what its run was started with, which the extension runs again. */
export type ResumableHead = ForgeRunResumeHead & {
  startedWith: NonNullable<ForgeRunResumeHead['startedWith']>;
};

/** How a part of a run ended, as its journal says it. */
export type ForgeRunPartEndStatus = NonNullable<ForgeRunJournalRead['lastEnd']>['status'];

/** The ends of a part after which the run can be taken up where it stopped. */
export const RESUMABLE_ENDS: ReadonlySet<ForgeRunPartEndStatus> = new Set([
  'cancelled',
  'failure',
  'interrupted',
]);

/** Why a resume is refused before it reads anything, one code for each way out. */
export type ResumeRefusalCode =
  /** The history no longer holds the run. */
  | 'RUN_NOT_IN_HISTORY'
  /** A run of this window, or of another process, writes its journal: wait for it. */
  | 'RUN_WRITING'
  /** No journal, or one that says no setup this version runs: its failures are run again instead. */
  | 'RESUME_UNAVAILABLE'
  /** A later run took it up or retried it, or it ended: that run is the one to look at. */
  | 'RESUME_ENDED'
  /** Its records were deleted or rewound: the clone is run again. */
  | 'RESUME_REMOVED'
  /** The org it wrote to is registered no more: added again, it is taken up. */
  | 'ORG_NOT_FOUND'
  /** That org was refreshed or replaced since: nothing of the run is there. */
  | 'RESUME_TARGET_CHANGED'
  /** The org it reads was refreshed or replaced since: the rest would come from another. */
  | 'RESUME_SOURCE_CHANGED'
  /** The read ceiling is another since: put back, the run is taken up. */
  | 'RESUME_CHANGED'
  /** The page holds the clone set up otherwise: the history takes it up as it was. */
  | 'RESUME_PAGE_CHANGED';

/** A run that is taken up where it stopped. */
export interface RunToResume {
  entry: ForgeExecutionResult;
  journalId: string;
  head: ResumableHead;
  startedAt: string;
  targetOrgId: string;
  end: { status: ForgeRunPartEndStatus; forgeId: string };
}

/** Why it is not, with the org it wrote to when known, and the run it waits for. */
export interface ResumeRefused {
  refused: string;
  code: ResumeRefusalCode;
  targetOrgId?: string;
  writing?: ForgeRunWriting;
}

/**
 * What a run that cannot be taken up is told to do when the org it reads is
 * another: remove what it wrote, then run it again, which without the
 * removal writes those records twice.
 */
export const RERUN_INSTEAD =
  'delete the records it created (Forge → History), then run the clone again. Nothing was ' +
  'read or written.';

/**
 * What it is told when its journal alone fails it: run its failures again,
 * which links to what the history keeps of it, before anything is deleted.
 */
const RETRY_INSTEAD =
  'run its failures again from its line in Forge → History, which links to what it wrote. ' +
  `Where that is not offered, ${RERUN_INSTEAD}`;

/** Where a resume reads the run it takes up. */
export interface ResumeSources {
  history: readonly ForgeExecutionResult[];
  journal?: Pick<ForgeRunJournal, 'lastEnd' | 'head'>;
  /** Why the journal is not to be written now: a run at work holds it. */
  busy(journalId: string): JournalBusy | undefined;
  /** What the rewinds of an org did of the runs that wrote to it, by the ledger of this machine. */
  rewoundIn?(orgId: string): Promise<ForgeRewoundOf>;
}

/**
 * The run `forgeId` names, to take up where it stopped, with its journal's
 * head and how its last part ended; or why it is not taken up. Read from
 * this machine alone: neither org is asked.
 */
export async function runToResume(
  forgeId: string,
  { history, journal, busy, rewoundIn }: ResumeSources,
): Promise<RunToResume | ResumeRefused> {
  const entry = history.find((e) => e.forgeId === forgeId);
  if (!entry) {
    return {
      code: 'RUN_NOT_IN_HISTORY',
      refused:
        'The run to resume is no longer in the history: what it wrote and where it stopped are ' +
        'not known. Delete the records it created first, from the older runs of Forge → History ' +
        'when it is listed there: run again without that, the clone writes them a second time. ' +
        'Nothing was read or written.',
    };
  }
  const targetOrgId = entry.targetOrgId;
  const unavailable = (says: string): ResumeRefused => ({
    code: 'RESUME_UNAVAILABLE',
    refused: `${says}: ${RETRY_INSTEAD}`,
    targetOrgId,
  });
  const ended: ResumeRefused = {
    code: 'RESUME_ENDED',
    refused:
      'This run was gone on with already, taken up or retried, or it ended: only the last part ' +
      'of a run that stopped can be resumed. That part is in Forge → History. Nothing was read ' +
      'or written.',
    targetOrgId,
  };
  const rewound = targetOrgId ? await rewoundIn?.(targetOrgId) : undefined;
  // Before its journal, which a part that ended took with it: read first, a
  // run taken up to its end was told that its journal was gone.
  if (forgeWentOnSince(entry, history, rewound)) return ended;
  // Asked from the history or Live Operations, neither of which opens the
  // run's results, the refusal sent the user to a Retry neither offered.
  if (!entry.journalId || !journal) {
    return unavailable('This run kept no journal to take it up from');
  }
  const held = busy(entry.journalId);
  if (held) {
    return { code: 'RUN_WRITING', refused: held.said, targetOrgId, writing: held.writing };
  }
  const end = await journal.lastEnd(entry.journalId);
  const head = await journal.head(entry.journalId);
  if (!end) {
    return unavailable(
      head
        ? 'The journal of this run does not say how its last part ended'
        : 'The journal of this run is no longer on this machine, or does not read as one',
    );
  }
  if (end.forgeId !== entry.forgeId || !RESUMABLE_ENDS.has(end.status)) return ended;
  const removed = forgeCutInItsLine(entry, history, rewound);
  if (removed !== undefined) {
    return {
      code: 'RESUME_REMOVED',
      refused:
        `The records ${removed === entry ? 'this run created' : 'a part of this run created'} ` +
        `were ${takenOn(removed, rewound)}: there is nothing to resume against. ${ONCE_ITS_RECORDS_WENT} ` +
        'Nothing was read or written.',
      targetOrgId,
    };
  }
  const startedWith = head?.resume?.startedWith;
  if (!head?.resume || !startedWith || head.targetOrgId !== targetOrgId) {
    return unavailable(
      head?.setupUnread === undefined
        ? 'The journal of this run does not say how it was set up'
        : 'The journal of this run says how it was set up in a way this version cannot read ' +
            `(${head.setupUnread})`,
    );
  }
  return {
    entry,
    journalId: entry.journalId,
    head: { ...head.resume, startedWith },
    startedAt: head.startedAt,
    targetOrgId: head.targetOrgId,
    end,
  };
}
