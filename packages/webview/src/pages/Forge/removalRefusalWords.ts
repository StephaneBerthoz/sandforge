import type { RunRemovalJob, RunRemovalRefusalFacts } from '@sandforge/shared';
import type { TFunction } from 'i18next';

import { callsHoldWords } from '../../utils/callsRunning';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { maskingUntoldText } from '../../utils/maskingUntold';

/**
 * A call as a line of the card names it: the one the run stopped during, or
 * one that broke once it was out, its answer never back. Said "the call the
 * run stopped during" of every call, the card read false of a run that had
 * ended, its call broken.
 */
export function callNamedOf(
  t: TFunction,
  call: { objectApiName: string; rows: number; broke?: true; gone?: number },
): string {
  const named = t(call.broke ? 'runRemoval.sync.callBroke' : 'runRemoval.sync.callStopped', {
    count: call.rows,
    formatted: formatNumber(call.rows),
    object: call.objectApiName,
  });
  // What the org may have made of it: those alone, every other row being on a
  // record the run's file names.
  return call.gone === undefined
    ? named
    : t('runRemoval.sync.callGone', {
        call: named,
        count: call.gone,
        formatted: formatNumber(call.gone),
      });
}

/**
 * What becomes of what a job the org would not let be read wrote, once the
 * removal of a clone goes on without it: left where it is (`unswept`), looked
 * for by the sweep ticked with the removal (`swept`), or left with no sweep to
 * look for it (`byHand`).
 */
const UNREAD_JOB_LEFT = {
  unswept: 'runRemoval.unreadJobLeft.unswept',
  swept: 'runRemoval.unreadJobLeft.swept',
  byHand: 'runRemoval.unreadJobLeft.byHand',
} as const;

/** The sentence of {@link UNREAD_JOB_LEFT}, of a removal in `org`. */
export function unreadJobLeftWords(
  t: TFunction,
  left: keyof typeof UNREAD_JOB_LEFT,
  org: string,
): string {
  return t(UNREAD_JOB_LEFT[left], { org });
}

/** What a removal was refused with, as `useBridgeMutation` holds it. */
export interface RemovalRefused {
  errorCode: string | null;
  errorPayload?: Record<string, unknown> | null;
}

/** What the card of a run knows beside the refusal of its removal. */
export interface RemovalRefusedOf {
  /** The org the run wrote to, as its user calls it. */
  org: string;
  /** What the page says of a run it keeps nothing of, by its key. */
  notKept?: string;
  /** What the page says of a call left named, which the sweep settles, by its key. */
  callUnswept?: string;
  /** Whether the run still at work is another window's. */
  elsewhere?: boolean;
}

/** A date of a refusal, at the reader's clock. */
function on(t: TFunction, date: string | undefined): string {
  return formatStoredDate(date, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown');
}

/** A Bulk API job of the run, as a sentence of a refusal names it. */
const jobNamed = (
  { jobId, objectApiName, rows }: RunRemovalJob,
  org: string,
): { job: string; object: string; count: number; formatted: string; org: string } => ({
  job: jobId ?? '',
  object: objectApiName,
  count: rows,
  formatted: formatNumber(rows),
  org,
});

/** What the org still holds of a job that has not ended, and from when a removal aborts one left open. */
function jobRunningWords(t: TFunction, job: RunRemovalJob, org: string): string[] {
  if (job.state !== 'Open') return [t('runRemoval.refused.jobWriting', jobNamed(job, org))];
  return [
    t('runRemoval.refused.jobOpen', jobNamed(job, org)),
    ...(job.openUntil === undefined
      ? []
      : [t('runRemoval.refused.jobOpenFrom', { from: on(t, job.openUntil) })]),
  ];
}

/**
 * Of a job the org would not let be read, until when a removal waits for it.
 * What it wrote no removal takes: said to go with the run once the job had
 * ended, as of a job the org says is running, it stayed in the org.
 */
function jobNotReadWords(t: TFunction, job: RunRemovalJob, org: string): string[] {
  const from = on(t, job.retryAt);
  if (job.settled) return [t('runRemoval.refused.jobPriced', { ...jobNamed(job, org), from })];
  return [
    t('runRemoval.refused.jobNotRead', jobNamed(job, org)),
    ...(job.retryAt === undefined ? [] : [t('runRemoval.refused.jobNotReadFrom', { from, org })]),
  ];
}

/**
 * Why SandForge refused to remove what a clone, a Sync run, a seed or a
 * Frozen load created, in the page's language, by the refusal's code and what
 * it names: said so, it needs no hint under it. `undefined` for what the org
 * answered, shown as it came, and for the refusals every page words the same
 * (Production Guard's, a mute's, a run still at work).
 */
export function removalRefusalWords(
  t: TFunction,
  { errorCode, errorPayload }: RemovalRefused,
  { org, notKept, callUnswept, elsewhere }: RemovalRefusedOf,
): string | undefined {
  const facts = (errorPayload ?? {}) as RunRemovalRefusalFacts;
  /**
   * The call the run stopped during, the jobs not read back and what the other
   * parts of a clone hold, after why nothing is left.
   */
  const stays = [
    ...(facts.call && callUnswept
      ? [t(callUnswept, { call: callNamedOf(t, facts.call), org })]
      : []),
    ...(facts.jobsUnread ?? []).map((job) => t('runRemoval.refused.jobUnread', jobNamed(job, org))),
    ...(facts.otherPartsHold
      ? [
          t('runRemoval.resultOtherPartsNotRemoved', {
            count: facts.otherPartsHold,
            formatted: formatNumber(facts.otherPartsHold),
            org,
          }),
        ]
      : []),
  ];
  switch (errorCode) {
    case 'NOT_KEPT':
      return t(notKept ?? 'runRemoval.sync.notKept');
    case 'RUNNING':
      return elsewhere
        ? t('runRemoval.refused.runningElsewhere')
        : t('runRemoval.sync.refusedRunning');
    case 'ORG_GONE':
      return t('runRemoval.sync.refusedOrgGone');
    case 'DUPLICATE':
    case 'REMOVAL_RUNNING':
      return t('runRemoval.refused.removing');
    case 'NOT_INITIALIZED':
      return t('runRemoval.refused.notReady');
    case 'ALREADY_REMOVED':
      return [
        t('runRemoval.refused.removed', { date: on(t, facts.removedAt) }),
        ...(facts.setsKept ? [t('runRemoval.refused.setsKept')] : []),
        ...stays,
      ].join(' ');
    case 'NOTHING_TO_REMOVE':
      return [
        facts.accepted || facts.jobsUnread
          ? t('runRemoval.refused.nothingNamed')
          : t('runRemoval.refused.nothing'),
        ...(facts.accepted ?? []).map((one) =>
          t('runRemoval.refused.callAccepted', {
            object: one.objectApiName,
            at: on(t, one.at),
            settledAt: on(t, one.settledAt),
          }),
        ),
        ...stays,
      ].join(' ');
    case 'JOB_UNDERWAY': {
      const unread = (facts.jobsUnread ?? []).flatMap((job) => jobNotReadWords(t, job, org));
      if (unread.length > 0 && !facts.jobsRunning?.length) {
        return [...unread, t('runRemoval.refused.nothingDeleted')].join(' ');
      }
      return [
        ...(facts.jobsRunning ?? []).flatMap((job) => jobRunningWords(t, job, org)),
        t('errors.jobUnderway.explanation'),
        t('errors.jobUnderway.action'),
        ...unread,
      ].join(' ');
    }
    case 'CALL_UNDERWAY':
      return callsHoldWords(facts.callsRunning, 'removal', t);
    case 'RUN_NOT_IN_HISTORY':
      return `${t('errors.runNotInHistory.explanation')} ${t('errors.runNotInHistory.action')}`;
    case 'NOT_RECORDED':
      return `${t('errors.notRecorded.explanation')} ${t('errors.journalGone.action')}`;
    case 'JOURNAL_GONE':
      return `${t('errors.journalGone.explanation')} ${t('errors.journalGone.action')}`;
    case 'IN_FLIGHT_UNREAD':
      return [
        t('errors.inFlightUnread.explanation'),
        ...(facts.reason === undefined
          ? []
          : [t('runRemoval.refused.orgSaid', { reason: facts.reason.replace(/\.$/, '') })]),
        t('errors.inFlightUnread.action'),
      ].join(' ');
    case 'SWEEP_UNAVAILABLE': {
      // The list of the sweep says it after a sentence begun before it.
      const said = t('runRemoval.sweep.listRefused.notInHistory');
      return said.charAt(0).toUpperCase() + said.slice(1);
    }
    case 'JOURNAL_UNAVAILABLE':
      return facts.path === undefined || facts.reason === undefined
        ? undefined
        : t('runRemoval.refused.journalUnwritten', { path: facts.path, reason: facts.reason });
    default:
      return undefined;
  }
}

/**
 * What the banner of a card shows of a removal that failed: a refusal of
 * SandForge's own in the page's words, which need no hint, or what came with
 * the hint of its code.
 */
export function removalErrorShown(
  t: TFunction,
  removal: RemovalRefused & { error: string },
  of: RemovalRefusedOf,
): { message: string; code?: string | null } {
  const said =
    removalRefusalWords(t, removal, of) ??
    maskingUntoldText(removal.error, (key, options) => t(key, options ?? {}));
  return said === undefined
    ? { message: removal.error, code: removal.errorCode }
    : { message: said };
}
