/**
 * What a run left in the target, for a retry of it: the ids it wrote, what is
 * known beside them, the roots it wrote under, and the rows the target may
 * hold of the calls it never had an answer of.
 *
 * Those rows were counted as failed and sent again as any refused row is, and
 * a target that had taken them held each twice. They are looked for in the
 * target first, as a resume of the run looks for them, by what its journal
 * kept of the call: those found are the run's, linked to and not written
 * again; those known not to be there are written; the user is asked about the
 * others before anything is written.
 */
import {
  forgeCutInItsLine,
  forgeLineOfRuns,
  forgeWentOnSince,
  type ForgeCallUnderway,
  type ForgeExecutionResult,
  type ForgeRewoundOf,
  type ForgeRunWriting,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { logger } from '../../logger.js';
import type {
  InFlightJobUnderway,
  InFlightObjectRows,
  InFlightReconciliation,
} from './ForgeInFlight.js';
import type { ForgeRunJournal, ForgeRunJournalRead } from './ForgeRunJournal.js';
import type { StoredRoots } from './ForgeRunStore.js';
import { leftByTheLine, type RunRetried } from './runRetried.js';
import { rootsSha256, sortedRootIds } from './stages/QueryRoots.js';

/** What a retry is built on: see the module's header. */
export interface RunToRetry {
  /** Source to target ids, those of the runs it was itself built on included. */
  written: Record<string, string>;
  left: RunRetried;
  /** Its journal, beside which the plan of its sample is kept while it is. */
  journalId?: string;
  roots?: StoredRoots;
  /** The rows the target may hold already, which the retry asks about. Absent when there are none. */
  perhapsWritten?: {
    rows: InFlightObjectRows[];
    jobsUnderway?: InFlightJobUnderway[];
    /** Where the key of its journal's prints is to be put back, when it is not there. */
    keyMissing?: string;
  };
}

/**
 * Why a run is not retried, one code for each way out. All had
 * `RETRY_UNAVAILABLE`, whose explanation is of a run nothing is known of: a
 * retry asked ten minutes too soon was told that the run was gone and to
 * clone again, which writes what it wrote a second time.
 */
export type RetryRefusalCode =
  /** Its target may still run a call it sent: retried from the time the refusal names. */
  | 'RETRY_TOO_SOON'
  /** A run of this window, or of another process, writes its journal: wait for it. */
  | 'RUN_WRITING'
  /** The target did not answer the search of its calls: reconnected, it is retried. */
  | 'RETRY_TARGET_UNREAD'
  /** The disk refused what that search found. */
  | 'JOURNAL_UNAVAILABLE'
  /** The history no longer holds the run. */
  | 'RUN_NOT_IN_HISTORY'
  /** It wrote to another org than the one asked for. */
  | 'RETRY_OTHER_ORG'
  /** The org it wrote to was refreshed or replaced since: nothing of the run is there. */
  | 'RETRY_TARGET_CHANGED'
  /** The org it read was refreshed or replaced since: the rest would come from another. */
  | 'RETRY_SOURCE_CHANGED'
  /** Retried or taken up since: what is left is that run's, whose failures are run again. */
  | 'RETRIED_SINCE'
  /** So it was, by a run deleted or rewound in part since: the rest of that one is deleted first. */
  | 'RETRIED_SINCE_DELETED'
  /** Recorded before runs kept what they wrote. */
  | 'NOT_RECORDED'
  /** Its records were deleted or rewound: an earlier run of the clone is retried, or it is run again. */
  | 'RETRY_UNAVAILABLE'
  /** Which records its query chose is kept nowhere: deleted first, it is run again. */
  | 'RETRY_ROOTS_GONE'
  /** Its ids were in its journal, which is gone. */
  | 'JOURNAL_GONE';

/** Why a run is not retried, with the run at work, or the calls under way, it waits for. */
export interface RetryRefused {
  refused: string;
  code: RetryRefusalCode;
  writing?: ForgeRunWriting;
  callsRunning?: ForgeCallUnderway[];
}

/**
 * The run to retry once the calls it never had an answer of were looked for,
 * or what keeps them from being looked for. What refuses it says which it
 * is: a call or a run it waits for, or, naming neither, a target that did
 * not answer, unless `code` says another reason.
 */
export type LostCallsLookedFor =
  | { entry: ForgeExecutionResult; reconciled?: InFlightReconciliation }
  | (Omit<RetryRefused, 'code'> & { code?: 'JOURNAL_UNAVAILABLE' });

/** Where the retry reads the runs before it. */
export interface RetrySources {
  history: readonly ForgeExecutionResult[];
  journal?: Pick<ForgeRunJournal, 'read'>;
  withIdsOf(run: ForgeExecutionResult): Promise<{ entry: ForgeExecutionResult } | { gone: string }>;
  lookForLostCalls(run: ForgeExecutionResult): Promise<LostCallsLookedFor>;
  /** Which of the orgs the run ran with, the one it wrote to first, is another org since: refreshed or replaced. */
  replacedSince?(run: ForgeExecutionResult): 'target' | 'source' | undefined;
  /** What the rewinds of an org did of the runs that wrote to it, by the ledger of this machine. */
  rewoundIn?(orgId: string): Promise<ForgeRewoundOf>;
}

/** The refusal of a retry whose lost calls were not looked for, under the code of what it waits for. */
function notLookedFor(looked: Exclude<LostCallsLookedFor, { entry: unknown }>): RetryRefused {
  const { callsRunning, writing, code = 'RETRY_TARGET_UNREAD' } = looked;
  return {
    ...looked,
    code: callsRunning ? 'RETRY_TOO_SOON' : writing ? 'RUN_WRITING' : code,
  };
}

/** What a retry whose run is no base for one tells of the records that run left. */
const DELETED_FIRST =
  'Delete the records it created, in Forge → History, then run the clone again from Review: run ' +
  'again without that, the clone writes them a second time. Nothing was read or written.';

/**
 * What to do once the records of a run went, a later part of a clone maybe:
 * run again from Review at once, the clone wrote those of the runs before it
 * a second time.
 */
export const ONCE_ITS_RECORDS_WENT =
  'Run the failures of an earlier run of this clone again, where Forge → History offers it. ' +
  'Otherwise delete the records of this clone it still offers to delete, then run it again from ' +
  'Review.';

/**
 * Why a retry of a clone from the records a query chose is refused: the
 * roots the run it retries wrote under are kept nowhere any more, and a
 * retry writes no other records than those.
 */
const ROOTS_OF_THE_RUN_RETRIED_GONE =
  'The run to retry cloned the records its query chose, and neither its journal nor its entry ' +
  'in the history keeps them any more: retried, it would write the records its query chooses ' +
  `now, which may be others. ${DELETED_FIRST}`;

/** Why a retry waits for the target to answer the search of the calls, and what to do about it. */
export function targetUnreadForRetry(org: string, why: string): string {
  return (
    `${org} could not be read for the calls the run to retry never had an answer of (${why}): ` +
    'retried without them, the records those calls wrote would be written a second time. ' +
    `Nothing was written. Reconnect ${org} on Organizations if its session expired, then retry.`
  );
}

/** How the records of a run were taken from the org, and when: by its removal, or by a rewind. */
export function takenOn(run: ForgeExecutionResult, rewound?: ForgeRewoundOf): string {
  return run.undo ? `deleted on ${run.undo.removedAt}` : `rewound on ${rewound?.(run)?.at}`;
}

/**
 * What the run `forgeId` left in `targetOrgId`, for a retry of it, or why it
 * cannot be retried.
 *
 * A run whose records were removed or rewound, or one built on such a run by
 * an earlier retry, left nothing to link to: a retry of it would write the
 * rows it failed against records that are gone. A run of another target, or
 * one recorded before runs kept their ids, says nothing of this target. One a
 * later run went on from is retried once the records of that one are gone,
 * deleted or rewound, and not while some may be left.
 *
 * Of a clone from the records a query chose, the roots it wrote under too
 * ({@link rootsOfTheRunRetried}): the retry writes those, not what its query
 * or a simulation since chooses. A run whose roots are kept nowhere any more
 * is refused rather than retried with others.
 */
export async function runToRetry(
  forgeId: string,
  targetOrgId: string,
  sources: RetrySources,
): Promise<RunToRetry | RetryRefused> {
  const { history, withIdsOf } = sources;
  const entry = history.find((e) => e.forgeId === forgeId);
  if (!entry) {
    return {
      code: 'RUN_NOT_IN_HISTORY',
      refused: `The run to retry is no longer in the history, so what it wrote is not known. ${DELETED_FIRST}`,
    };
  }
  if (entry.targetOrgId !== targetOrgId) {
    return {
      code: 'RETRY_OTHER_ORG',
      refused:
        'The run to retry wrote to another org than this one. Run its failures again from its ' +
        'line in Forge → History, which goes to the org it wrote to. Nothing was read or written.',
    };
  }
  if (!entry.idRemapTable) {
    return {
      code: 'NOT_RECORDED',
      refused:
        'The run to retry kept no record of what it wrote: run again, the clone writes its ' +
        'records a second time. Nothing was read or written.',
    };
  }
  const rewound = await sources.rewoundIn?.(targetOrgId);
  const gone = forgeCutInItsLine(entry, history, rewound);
  if (gone) {
    return {
      code: 'RETRY_UNAVAILABLE',
      refused:
        `The records ${gone === entry ? 'the run to retry created' : 'a run it was built on created'} ` +
        `were ${takenOn(gone, rewound)}: there is nothing to retry against. ${ONCE_ITS_RECORDS_WENT}`,
    };
  }
  const since = forgeWentOnSince(entry, history, rewound);
  if (since && forgeCutInItsLine(since, history, rewound)) {
    return {
      code: 'RETRIED_SINCE_DELETED',
      refused:
        `The run to retry was gone on with since, by the run of ${since.timestamp}, and records of ` +
        'this clone were deleted or rewound since: retried from here, what is left of that one ' +
        'would be written a second time. Delete what is left of its records, from its line in ' +
        'Forge → History, then run the failures of this one again. Nothing was read or written.',
    };
  }
  if (since) {
    return {
      code: 'RETRIED_SINCE',
      refused:
        `The run to retry was gone on with since, by the run of ${since.timestamp}: retried from ` +
        'here, the records that one wrote would be written a second time. Run its failures again ' +
        'instead, from its line in Forge → History. Nothing was read or written.',
    };
  }
  const replaced = sources.replacedSince?.(entry);
  if (replaced === 'target') {
    return {
      code: 'RETRY_TARGET_CHANGED',
      refused:
        'The org the run to retry wrote to was refreshed or replaced since: what the run wrote is ' +
        'not there. Run the clone again from Review into it as it is now. Nothing was read or written.',
    };
  }
  if (replaced === 'source') {
    return {
      code: 'RETRY_SOURCE_CHANGED',
      refused:
        'The org the run to retry read was refreshed or replaced since: the rest would come from ' +
        `another org than what it wrote. ${DELETED_FIRST}`,
    };
  }
  const roots = entry.roots ? await rootsOfTheRunRetried(entry, sources.journal) : undefined;
  if (entry.roots && !roots) {
    return { code: 'RETRY_ROOTS_GONE', refused: ROOTS_OF_THE_RUN_RETRIED_GONE };
  }
  // The calls it never had an answer of, before its ids are read: those found are among them.
  const looked = await sources.lookForLostCalls(entry);
  if ('refused' in looked) return notLookedFor(looked);
  // A run past the bound wrote what its journal says, every part of it.
  const read = await withIdsOf(looked.entry);
  if ('gone' in read) return { code: 'JOURNAL_GONE', refused: read.gone };
  const written = read.entry.idRemapTable ?? {};
  const line = forgeLineOfRuns(looked.entry, history);
  const rows = rowsPerhapsWritten(line, written, looked.reconciled);
  const { underway: jobsUnderway, keyMissing } = looked.reconciled ?? {};
  return {
    written,
    left: {
      ...(await leftByTheLine(line, withIdsOf)),
      ...(await everyRowLeft(read.entry, sources.journal)),
    },
    ...(entry.journalId !== undefined ? { journalId: entry.journalId } : {}),
    ...(roots ? { roots } : {}),
    ...(rows.length > 0
      ? {
          perhapsWritten: {
            rows,
            ...(jobsUnderway ? { jobsUnderway } : {}),
            ...(keyMissing !== undefined ? { keyMissing } : {}),
          },
        }
      : {}),
  };
}

/** What the journal of the run retried says, while it is kept and reads. */
async function journalOfTheRunRetried(
  entry: ForgeExecutionResult,
  journal: RetrySources['journal'],
): Promise<ForgeRunJournalRead | undefined> {
  if (entry.journalId === undefined || !journal) return undefined;
  return journal.read(entry.journalId).catch((err: unknown) => {
    logger.warn(
      `Forge retry: the journal of the run retried could not be read (${extractErrorMessage(err)})`,
    );
    return undefined;
  });
}

/** The rows the run retried left, whole, from its journal: its entry names the first of many. */
async function everyRowLeft(
  entry: ForgeExecutionResult,
  journal: RetrySources['journal'],
): Promise<Pick<RunRetried, 'rowsLeft'>> {
  if (!entry.rowsLeft?.some(({ more }) => more !== undefined)) return {};
  const kept = await journalOfTheRunRetried(entry, journal);
  return kept?.rowsLeft ? { rowsLeft: kept.rowsLeft } : {};
}

/**
 * The roots the clone from records `entry` wrote under, for a retry of it
 * to write again: as its journal names them while it is kept
 * (`ForgeRunJournalRead.roots`) — a run stopped part way, or past the
 * bound —, else as its entry in the history names them one by one
 * (`ForgeRunRoots.ids`), the journal of a run that ended having gone with
 * it. Each held to the SHA-256 the run took of its ids. Undefined when
 * neither holds them whole.
 */
async function rootsOfTheRunRetried(
  entry: ForgeExecutionResult,
  journal: RetrySources['journal'],
): Promise<StoredRoots | undefined> {
  const ran = entry.roots;
  if (!ran) return undefined;
  const named = (await journalOfTheRunRetried(entry, journal))?.roots;
  if (
    named &&
    named.objectApiName.toLowerCase() === ran.objectApiName.toLowerCase() &&
    rootsSha256(named.ids) === named.sha256
  ) {
    return named;
  }
  if (!ran.ids || ran.idsLeftOut !== undefined || ran.ids.length !== ran.asked) return undefined;
  const ids = sortedRootIds(ran.ids.map((root) => root.source));
  if (rootsSha256(ids) !== ran.sha256) return undefined;
  return {
    objectApiName: ran.objectApiName,
    ids,
    sha256: ran.sha256,
    readAt: ran.readAt,
    ...(ran.query ? { query: { ...ran.query } } : {}),
  };
}

/**
 * `entry` without the rows a search of the target settled, among those its
 * calls may have written: found, they are among its ids; not found, they are
 * not in the target. The next retry, and a removal, ask nothing of them. Of
 * an object with rows the search could not tell, all are kept. Left empty
 * rather than taken off, the list still says a call was lost: the rows found
 * went through no second pass (`whatTheLineLeft`).
 */
export function withoutRowsSettled(
  entry: ForgeExecutionResult,
  { lookedFor, uncertain }: Pick<InFlightReconciliation, 'lookedFor' | 'uncertain'>,
): ForgeExecutionResult {
  if (!entry.mayHaveBeenWritten || !lookedFor) return entry;
  const untold = new Set(uncertain.map(({ objectApiName }) => objectApiName));
  const left = entry.mayHaveBeenWritten.flatMap(({ objectApiName, sourceIds }) => {
    if (untold.has(objectApiName)) return [{ objectApiName, sourceIds }];
    const ids = sourceIds.filter((id) => !lookedFor.has(id));
    return ids.length > 0 ? [{ objectApiName, sourceIds: ids }] : [];
  });
  return { ...entry, mayHaveBeenWritten: left };
}

/**
 * Per object, the rows a retry built on the runs of `line` may write twice:
 * those the search of the last one's calls could not tell, and those of a
 * call no journal kept, which nothing can look for.
 *
 * @param line - The run retried, the run it retried, and so on back.
 * @param written - The ids the retry is handed: a row in it is not written again.
 * @param reconciled - What the search of the calls of the run retried found, when one was made.
 */
export function rowsPerhapsWritten(
  line: ReadonlyArray<Pick<ForgeExecutionResult, 'mayHaveBeenWritten'> | undefined>,
  written: Readonly<Record<string, string>>,
  reconciled?: Pick<InFlightReconciliation, 'lookedFor' | 'uncertain'>,
): InFlightObjectRows[] {
  const rows = new Map<string, number>();
  const add = (objectApiName: string, count: number): void => {
    if (count > 0) rows.set(objectApiName, (rows.get(objectApiName) ?? 0) + count);
  };
  for (const entry of reconciled?.uncertain ?? []) add(entry.objectApiName, entry.rows);
  const seen = new Set(reconciled?.lookedFor ?? []);
  for (const run of line) {
    for (const { objectApiName, sourceIds } of run?.mayHaveBeenWritten ?? []) {
      const unknown = sourceIds.filter((id) => !seen.has(id) && written[id] === undefined);
      unknown.forEach((id) => seen.add(id));
      add(objectApiName, unknown.length);
    }
  }
  return [...rows].map(([objectApiName, count]) => ({ objectApiName, rows: count }));
}
