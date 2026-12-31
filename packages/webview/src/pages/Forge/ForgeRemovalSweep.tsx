import React, { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  ForgeRedatedByAutomation,
  ForgeRemovalLeftCount,
  ForgeRunBeside,
  ForgeSweepClasses,
  ForgeSweepLeftClass,
  ForgeSweepFound,
  ForgeSweepHandWork,
  ForgeSweepListing,
  ForgeSweepMark,
  ForgeSweepObjectResult,
  ForgeSweepRefusalReason,
  ForgeSweepRefusedRecords,
  ForgeSweepResult,
  ForgeSweepUnread,
  ForgeSweepUnreadCode,
  ForgeUnendedRun,
} from '@sandforge/shared';
import { redatedInAll } from '@sandforge/shared';
import { cn } from '../../theme';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { removalReasonText } from '../../utils/removalReason';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { MuteEntryList } from '../../components/ui/AutomationMuteBox';
import { RedatedByAutomationLine } from '../../components/ui/RedatedByAutomationLine';
import { colon, semicolon } from '../../i18n/typography';
import { removalHeldParts } from './removalHeldParts';
import { sweepListErrorWords } from './sweepListErrorWords';

/** How long the read may take: the target's automation, then one read per object. */
const READ_TIMEOUT_MS = 150_000;

/**
 * How many objects a line names. A sweep looks at the children of the run's
 * objects too, up to 300 of them: named in full, the line filled the
 * confirmation and pushed the org's name out of it.
 */
const OBJECTS_NAMED = 12;

/** Why what a sweep leaves stays, each in a line: the product says it, as `--help` does. */
const STAYS_KEYS = [
  'runRemoval.sweep.staysOtherUser',
  'runRemoval.sweep.staysUntied',
  'runRemoval.sweep.staysTooLate',
  'runRemoval.sweep.staysChanged',
  'runRemoval.sweep.staysUnreadable',
  'runRemoval.sweep.staysRefused',
  'runRemoval.sweep.staysNotCreated',
  'runRemoval.sweep.staysLeftTheOrg',
  'runRemoval.sweep.staysOverBound',
  'runRemoval.sweep.staysOtherMachines',
] as const;

/** What `forge:undo-sweep:request` answers. */
interface SweepAnswer {
  forgeId: string;
  listing: ForgeSweepListing;
}

/** What a sweep's result says of what it found and left, by class. */
const LEFT_KEYS: Record<ForgeSweepLeftClass['class'], string> = {
  late: 'runRemoval.sweep.leftLate',
  untied: 'runRemoval.sweep.leftUntied',
};

/** What a sweep's result says first, by how it ended. */
const RESULT_TITLE_KEYS: Record<ForgeSweepResult['status'], string> = {
  success: 'runRemoval.sweep.resultSuccess',
  partial: 'runRemoval.sweep.resultPartial',
  failure: 'runRemoval.sweep.resultFailure',
  cancelled: 'runRemoval.sweep.resultCancelled',
  refused: 'runRemoval.sweep.resultRefused',
};

/** The colour of that first line. */
const RESULT_TITLE_CLASSES: Record<ForgeSweepResult['status'], string> = {
  success: 'text-status-success',
  partial: 'text-status-warning',
  failure: 'text-status-error',
  cancelled: 'text-status-warning',
  refused: 'text-status-warning',
};

/** A count in a sentence: the plural the count picks, the number as the reader writes it. */
function counted(
  t: TFunction,
  key: string,
  count: number,
  extra: Record<string, string> = {},
): string {
  return t(key, { count, formatted: formatNumber(count), ...extra });
}

/** A window's date as the panel writes its dates, to the second. */
function shownAt(t: TFunction, iso: string): string {
  return formatStoredDate(iso, 'yyyy-MM-dd HH:mm:ss') ?? t('common.dateUnknown');
}

/** Objects by name, the first few when there are many, and how many more. */
function namedObjects(t: TFunction, names: readonly string[]): string {
  if (names.length <= OBJECTS_NAMED) return names.join(', ');
  return t('runRemoval.sweep.objectsMore', {
    objects: names.slice(0, OBJECTS_NAMED).join(', '),
    formatted: formatNumber(names.length - OBJECTS_NAMED),
  });
}

/** Records in all, of per-object counts. */
function totalOf(counts: readonly ForgeRemovalLeftCount[]): number {
  return counts.reduce((sum, { count }) => sum + count, 0);
}

/** Per-object counts in a sentence. */
function perObject(counts: readonly ForgeRemovalLeftCount[]): string {
  return counts.map((c) => `${c.objectApiName} (${formatNumber(c.count)})`).join(', ');
}

/** How one object's records fall in the classes the extension put them in, those it found. */
function classParts(t: TFunction, classes: ForgeSweepClasses): string[] {
  const { sameSave = 0, ofCall = 0, madeOver, late, untied, changedDuring: during = 0 } = classes;
  const made = classes.made - ofCall;
  const changed = (classes.changed ?? 0) - during;
  return [
    ofCall > 0 ? counted(t, 'runRemoval.sweep.classOfCall', ofCall) : '',
    made > 0 ? counted(t, 'runRemoval.sweep.classMade', made) : '',
    sameSave > 0 ? counted(t, 'runRemoval.sweep.classSameSave', sameSave) : '',
    madeOver > 0 ? counted(t, 'runRemoval.sweep.classMadeOver', madeOver) : '',
    late > 0 ? counted(t, 'runRemoval.sweep.classLate', late) : '',
    untied > 0 ? counted(t, 'runRemoval.sweep.classUntied', untied) : '',
    changed > 0 ? counted(t, 'runRemoval.sweep.classChanged', changed) : '',
    during > 0 ? counted(t, 'runRemoval.sweep.classChangedDuring', during) : '',
  ].filter(Boolean);
}

/** Of what a sweep ties to an object, in the classes it takes, what it takes for the target's automation. */
function redatedIn(
  classes: ForgeSweepClasses | undefined,
  taken: { late: boolean; untied: boolean },
): ForgeRedatedByAutomation | undefined {
  const { made, madeOver, late, untied } = classes?.redatedByAutomation ?? {};
  return redatedInAll([
    made,
    madeOver,
    taken.late ? late : undefined,
    taken.untied ? untied : undefined,
  ]);
}

/**
 * The records a sweep takes with no more asked: what it ties to the run, but
 * what changed since the run, which it keeps unless what changed is included,
 * and nothing past the bound. A list counted a task changed since among what
 * the sweep took, which the sweep then kept.
 */
function takenWithNoMoreAsked(found: ForgeSweepListing['found']): number {
  return found.reduce((sum, { classes, overBound }) => {
    if (!classes || overBound) return sum;
    const changed = (classes.changedIn?.made ?? 0) + (classes.changedIn?.madeOver ?? 0);
    return sum + Math.max(0, tiedOf(classes) - changed);
  }, 0);
}

/** The records of one object a sweep ties to the run: made for it, or on a record it wrote over. */
function tiedOf(classes: ForgeSweepClasses): number {
  return classes.made + classes.madeOver;
}

/**
 * The warning for what a sweep cannot tell from the automation's among what
 * it takes, as `--sweep-list` words it: a record made by hand as the run's
 * user under the run's records within a minute of them, within a quarter of
 * an hour once what came late is ticked, at any time of the run once what is
 * tied to nothing is. The page said only the first, and nothing at all once
 * the box of what is tied to nothing was ticked over a list that tied nothing
 * to the run: the box that takes the most hand work, refused only for the
 * hand work the extension sees. Said when what the sweep takes holds records
 * of those classes, none past the bound, which it does not sweep.
 */
function ownWorkKey(
  found: ForgeSweepListing['found'],
  taken: { late: boolean; untied: boolean },
): string | undefined {
  const holds = (count: (classes: ForgeSweepClasses) => number): boolean =>
    found.some(
      ({ classes, overBound }) => classes !== undefined && !overBound && count(classes) > 0,
    );
  const late = taken.late && holds((classes) => classes.late);
  if (taken.untied && holds((classes) => classes.untied)) {
    return late ? 'runRemoval.sweep.ownWorkLateUntied' : 'runRemoval.sweep.ownWorkUntied';
  }
  if (late) return 'runRemoval.sweep.ownWorkLate';
  // What it ties to the run, changed since or not: what a person made by
  // hand under the run's records reads as the automation's all the same. A
  // record of a call is told by its values, never by what it hangs from.
  return holds((classes) => tiedOf(classes) - (classes.ofCall ?? 0))
    ? 'runRemoval.sweep.ownWork'
    : undefined;
}

/** What a sweep's result says of what went along with the run's records, by class. */
const GONE_ALONG_KEYS: Record<ForgeSweepLeftClass['class'], string> = {
  late: 'runRemoval.sweep.goneAlongLate',
  untied: 'runRemoval.sweep.goneAlongUntied',
};

/**
 * The two ticks under a sweep's list. A sweep takes what it ties to the run;
 * what came late and what is tied to nothing it lists and keeps, unless each
 * is ticked.
 */
export interface SweepTicks {
  /** Take too what the listing says came late (`ForgeSweepListing.late`). */
  sweepLate?: true;
  /** Take too what it says is tied to nothing of the run (`ForgeSweepListing.untied`). */
  sweepUntied?: true;
}

/** A confirmation's sweep: its tick, the two under its list, and what a removal's request says of them. */
export interface RemovalSweepAsked {
  sweep: boolean;
  setSweep: (sweep: boolean) => void;
  ticks: SweepTicks;
  setTicks: (ticks: SweepTicks) => void;
  /** What the request says of the sweep: nothing unless it is ticked. */
  asked: { sweep?: true } & SweepTicks;
}

/**
 * The state a confirmation's sweep is asked with. The tick of the sweep sets
 * both of the others back: they answer a list read for this opening, and a
 * record deleted on a tick left from the last one was never asked for.
 */
export function useRemovalSweep(): RemovalSweepAsked {
  const [state, setState] = useState<{ sweep: boolean; ticks: SweepTicks }>({
    sweep: false,
    ticks: {},
  });
  const setSweep = useCallback((sweep: boolean) => setState({ sweep, ticks: {} }), []);
  const setTicks = useCallback(
    (ticks: SweepTicks) => setState((current) => ({ ...current, ticks })),
    [],
  );
  return {
    sweep: state.sweep,
    setSweep,
    ticks: state.ticks,
    setTicks,
    asked: state.sweep ? { sweep: true, ...state.ticks } : {},
  };
}

/** The parts of a sweep's list that say what a sweep can take. */
type SweepListed = Pick<ForgeSweepListing, 'found' | 'lateRefusal' | 'untied'>;

/** Per object, the records left in the org that a sweep can take. */
type LeftByObject = Readonly<Record<string, number>>;

/**
 * What a list shows that a sweep can take. An object past the bound is swept
 * of nothing, and a class the list says cannot be asked for has no tick:
 * offered on the card, they would be offered for good.
 */
function leftToTake({ found, lateRefusal, untied }: SweepListed): LeftByObject {
  return Object.fromEntries(
    found
      .filter(({ overBound }) => !overBound)
      .map(({ objectApiName, count, classes }) => [
        objectApiName,
        count -
          (lateRefusal !== undefined ? (classes?.late ?? 0) : 0) -
          (untied?.refusal !== undefined ? (classes?.untied ?? 0) : 0),
      ]),
  );
}

/**
 * What a removal's sweep leaves to take: of what it set out to delete, what it
 * neither deleted nor found gone, and what it listed and kept for a tick. A
 * sweep refused, or stopped before its first delete, changes nothing of what
 * was known before it, nor does one of an object it could not read.
 */
function leftBySweep(before: LeftByObject, swept: ForgeSweepResult): LeftByObject {
  const { status, objects, left = [], unread } = swept;
  if (status === 'refused' || (status === 'cancelled' && objects.length === 0)) return before;
  const after: Record<string, number> = {};
  const add = (objectApiName: string, count: number): void => {
    after[objectApiName] = (after[objectApiName] ?? 0) + count;
  };
  for (const { objectApiName, found, deleted, alreadyGone } of objects) {
    add(objectApiName, found - deleted - alreadyGone);
  }
  for (const kept of left) {
    if (kept.refusal !== undefined) continue;
    for (const { objectApiName, count } of kept.objects) add(objectApiName, count);
  }
  // One it read is counted above, and can be here too, for a lookup of it that
  // would not be read; one object can be here several times.
  for (const { objectApiName } of unread) after[objectApiName] ??= before[objectApiName] ?? 0;
  return after;
}

/** What a run's card remembers of its sweep's lists: see {@link useSweepLeft}. */
export interface SweepLeft {
  /** The records a sweep can still take, by the last list read of the run or the last sweep of it. */
  left: number;
  /** Whether the last sweep left something unread that another may read: what it holds is not known. */
  notAllRead: boolean;
  /** Told each list, as it is read. */
  note: (listing: SweepListed) => void;
}

/**
 * What the last list of a run's sweep showed that no removal has taken. A
 * list can settle the call that alone had the card offer a removal: closed
 * there without a confirmation, the card offered nothing more, and what the
 * list had just named stayed in the org.
 *
 * A removal's sweep reads that list again, and its result says what is left.
 * One that took all it was asked to ends a success with what came late still
 * in the org, its tick left off: only what it took is forgotten.
 *
 * @param runId - The run of the card: another run's list says nothing of it.
 * @param removed - The removal just answered, with its sweep when it had one.
 */
export function useSweepLeft(
  runId: string,
  removed: { runId: string; sweep?: ForgeSweepResult } | undefined,
): SweepLeft {
  const [last, setLast] = useState<{
    runId: string;
    left: LeftByObject;
    notAllRead?: boolean;
  } | null>(null);
  const note = useCallback(
    (listing: SweepListed) => setLast({ runId, left: leftToTake(listing) }),
    [runId],
  );
  useEffect(() => {
    const swept = removed?.runId === runId ? removed.sweep : undefined;
    if (!swept) return;
    setLast((before) => ({
      runId,
      left: leftBySweep(before?.runId === runId ? before.left : {}, swept),
      notAllRead: swept.status !== 'refused' && sweepNotAllRead(swept),
    }));
  }, [removed, runId]);
  return {
    left:
      last?.runId === runId ? Object.values(last.left).reduce((sum, count) => sum + count, 0) : 0,
    notAllRead: last?.runId === runId && last.notAllRead === true,
    note,
  };
}

/**
 * Whether a sweep's list says nothing of the run is left to take: it found
 * nothing, and left no object nor flow unread that a read again could open.
 * An object that keeps no date is read by no sweep, and holds nothing back.
 */
export function foundNothingLeft(listing: ForgeSweepListing): boolean {
  const gaps = listing.automationGaps;
  return (
    listing.found.length === 0 &&
    listing.unread.every((unread) => unread.undated === true) &&
    (listing.notLooked ?? []).length === 0 &&
    gaps?.error === undefined &&
    (gaps?.flowsNotRead ?? 0) === 0
  );
}

/** The words of each reason a sweep gives of its own for an object it left unread. */
const UNREAD_REASONS: Record<ForgeSweepUnreadCode, string> = {
  notQueryable: 'runRemoval.sweep.unreadReason.notQueryable',
  notDeletable: 'runRemoval.sweep.unreadReason.notDeletable',
  undated: 'runRemoval.sweep.unreadReason.undated',
  flagUnread: 'runRemoval.sweep.unreadReason.flagUnread',
  noSuchObject: 'runRemoval.sweep.unreadReason.noSuchObject',
  tieUnread: 'runRemoval.sweep.unreadReason.tieUnread',
  overBound: 'runRemoval.sweep.unreadReason.overBound',
  notAnswered: 'runRemoval.sweep.unreadReason.notAnswered',
  childrenUnread: 'runRemoval.sweep.unreadReason.childrenUnread',
  automatedUserUnread: 'runRemoval.sweep.unreadReason.automatedUserUnread',
};

/**
 * Whether a sweep left something unread that another may read — the network
 * cut its read, or the org could not answer it then —: it is not finished,
 * and what is there is not known.
 */
export function sweepNotAllRead({
  unread,
  automationGaps,
}: Pick<ForgeSweepResult, 'unread' | 'automationGaps'>): boolean {
  return automationGaps?.mayPass === true || unread.some((one) => one.mayPass === true);
}

/**
 * Why a sweep did not look at an object, in the page's language: the sweep's
 * own reasons carry a code. What the org answered has none, and is shown as
 * the org says it.
 */
function unreadReason(t: TFunction, unread: ForgeSweepUnread): string {
  if (unread.code === undefined) return unread.reason;
  if (unread.code === 'tieUnread' && unread.field === undefined) {
    return t('runRemoval.sweep.unreadReason.tieUnreadAll', { said: unread.said });
  }
  return t(UNREAD_REASONS[unread.code], {
    field: unread.field,
    said: unread.said,
    bound: unread.bound === undefined ? undefined : formatNumber(unread.bound),
  });
}

/** The words of each reason a sweep, or what it keeps, is refused for. */
const REFUSAL_REASONS: Record<ForgeSweepRefusalReason['code'], string> = {
  undatedRun: 'runRemoval.sweep.refusalReason.undatedRun',
  userUntold: 'runRemoval.sweep.refusalReason.userUntold',
  severalUsers: 'runRemoval.sweep.refusalReason.severalUsers',
  userUnread: 'runRemoval.sweep.refusalReason.userUnread',
  userGone: 'runRemoval.sweep.refusalReason.userGone',
  idsGone: 'runRemoval.sweep.refusalReason.idsGone',
  guardBlocked: 'runRemoval.sweep.refusalReason.guardBlocked',
  declined: 'runRemoval.sweep.refusalReason.declined',
  handWork: 'runRemoval.sweep.refusalReason.handWork',
  otherRuns: 'runRemoval.sweep.refusalReason.otherRuns',
  otherMachines: 'runRemoval.sweep.refusalReason.otherMachines',
  lateOfAnotherRun: 'runRemoval.sweep.refusalReason.lateOfAnotherRun',
};

/** What each run beside this one does, by its action in the audit trail. */
const UNENDED_RUNS: Readonly<Record<string, string>> = {
  anonymize_execute: 'runRemoval.sweep.refusalReason.unendedRun.anonymize_execute',
  autopilot_execute: 'runRemoval.sweep.refusalReason.unendedRun.autopilot_execute',
  backup_restore: 'runRemoval.sweep.refusalReason.unendedRun.backup_restore',
  checkpoint_replay: 'runRemoval.sweep.refusalReason.unendedRun.checkpoint_replay',
  checkpoint_rewind: 'runRemoval.sweep.refusalReason.unendedRun.checkpoint_rewind',
  checkpoint_undo: 'runRemoval.sweep.refusalReason.unendedRun.checkpoint_undo',
  forge_execute: 'runRemoval.sweep.refusalReason.unendedRun.forge_execute',
  frozen_load: 'runRemoval.sweep.refusalReason.unendedRun.frozen_load',
  realtime_sync: 'runRemoval.sweep.refusalReason.unendedRun.realtime_sync',
  seed_clone: 'runRemoval.sweep.refusalReason.unendedRun.seed_clone',
  seed_csv_import: 'runRemoval.sweep.refusalReason.unendedRun.seed_csv_import',
  seed_execute: 'runRemoval.sweep.refusalReason.unendedRun.seed_execute',
  subject_erase: 'runRemoval.sweep.refusalReason.unendedRun.subject_erase',
  sync_execute: 'runRemoval.sweep.refusalReason.unendedRun.sync_execute',
};

/** The runs beside this one that never said they ended: which, since when, and up to when each counts. */
function unendedWords(t: TFunction, unended: readonly ForgeUnendedRun[] = []): string[] {
  const minute = (at: string): string =>
    formatStoredDate(at, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown');
  return unended.map(({ action, begunAt, countedTo, stopped, finishedAt }) => {
    const said = {
      run: UNENDED_RUNS[action] ? t(UNENDED_RUNS[action]) : action,
      begun: minute(begunAt),
      until: minute(countedTo),
    };
    if (finishedAt !== undefined) {
      return t('runRemoval.sweep.refusalReason.unendedFinished', {
        ...said,
        finished: minute(finishedAt),
      });
    }
    return t(
      stopped
        ? 'runRemoval.sweep.refusalReason.unendedStopped'
        : 'runRemoval.sweep.refusalReason.unended',
      said,
    );
  });
}

/** One reason of a refusal, in the page's language. */
function refusalReason(t: TFunction, reason: ForgeSweepRefusalReason): string {
  const key = REFUSAL_REASONS[reason.code];
  switch (reason.code) {
    case 'severalUsers':
      return t(key, { formatted: formatNumber(reason.users) });
    case 'otherRuns':
      return [
        counted(t, key, reason.runs),
        ...unendedWords(t, reason.unended),
        ...(reason.unended ? [t('runRemoval.sweep.refusalReason.unendedByHand')] : []),
      ].join(' ');
    case 'lateOfAnotherRun':
      return [t(key), ...unendedWords(t, reason.unended)].join(' ');
    case 'handWork':
      return t(
        reason.objects.some((object) => (object.ofCalls ?? 0) > 0)
          ? 'runRemoval.sweep.refusalReason.handWorkOfCalls'
          : key,
        { objects: perObject(reason.objects) },
      );
    case 'userGone':
      return reason.said === undefined
        ? t(key)
        : t('runRemoval.sweep.refusalReason.userGoneSaid', { said: reason.said });
    case 'userUnread':
    case 'guardBlocked':
      return t(key, { said: reason.said });
    default:
      return t(key);
  }
}

/**
 * Why a sweep, or what it keeps, is refused, in the page's language: the
 * product's own reasons carry a code, each a sentence, the first of which
 * goes on from the words before it. A refusal with none — what the org
 * answered, or one kept before the codes were — is shown as it came.
 */
function refusalWords(
  t: TFunction,
  refusal: string,
  reasons: readonly ForgeSweepRefusalReason[] | undefined,
): string {
  if (!reasons || reasons.length === 0) return refusal;
  return reasons
    .map((reason) => refusalReason(t, reason))
    .map((words, i) => (i === 0 ? words : words.charAt(0).toLocaleUpperCase() + words.slice(1)))
    .join(' ');
}

/**
 * How many of an object's records of hand work, or of a call, the list names:
 * as many as a call writes at most, since each is looked up by what is said
 * here. Ten were named of the two hundred a call may have left, and the rest
 * had no Id.
 */
const RECORDS_NAMED = 200;

/** A record by its name and its Id, or by its Id when it has no name. */
const recordNamed = ({ id, name }: { id: string; name?: string }): string =>
  name === undefined ? id : `${name} (${id})`;

/**
 * The records a sweep takes for those of the run's call, each with when it
 * was created: known by their values alone, they are looked at before the
 * removal is confirmed, and three names of thirty told nothing to look up.
 */
const CallRecords: React.FC<{ found: ForgeSweepFound }> = ({
  found: { objectApiName, callRecords = [] },
}) => {
  const { t } = useTranslation();
  if (callRecords.length === 0) return null;
  return (
    <details className="ml-3" data-testid={`forge-sweep-call-records-${objectApiName}`}>
      <summary className="cursor-pointer text-text-secondary">
        {t('runRemoval.sweep.callRecords')}
      </summary>
      <ul className="ml-3 flex flex-col">
        {callRecords.slice(0, RECORDS_NAMED).map((record) => (
          <li key={record.id} className="wrap-break-word">
            {t('runRemoval.sweep.callRecord', {
              record: recordNamed(record),
              at: shownAt(t, record.created),
            })}
          </li>
        ))}
        {callRecords.length > RECORDS_NAMED && (
          <li>
            {t('runRemoval.sweep.recordsMore', {
              formatted: formatNumber(callRecords.length - RECORDS_NAMED),
            })}
          </li>
        )}
      </ul>
    </details>
  );
};

/**
 * The records of the hand work found of an object, by name and Id, on
 * demand: the person is asked to look at them in the org, and told a count
 * alone had nothing to look them up by.
 */
const HandWorkRecords: React.FC<{ records: ForgeSweepHandWork['records'] }> = ({
  records = [],
}) => {
  const { t } = useTranslation();
  if (records.length === 0) return null;
  const named = records
    .slice(0, RECORDS_NAMED)
    .map((one) =>
      one.alike
        ? t('runRemoval.sweep.handWorkAlike', { record: recordNamed(one) })
        : recordNamed(one),
    )
    .join(records.some(({ alike }) => alike) ? semicolon() : ', ');
  return (
    <details className="ml-3">
      <summary className="cursor-pointer text-text-secondary">
        {t('runRemoval.sweep.names')}
      </summary>
      <span className="wrap-break-word">
        {records.length > RECORDS_NAMED
          ? t('runRemoval.sweep.objectsMore', {
              objects: named,
              formatted: formatNumber(records.length - RECORDS_NAMED),
            })
          : named}
      </span>
    </details>
  );
};

/** What a refused box keeps, per object by name and Id: its reason says to delete there what is the run's. */
const RefusedRecords: React.FC<{ objects?: ForgeSweepRefusedRecords[]; testId: string }> = ({
  objects = [],
  testId,
}) => (
  <>
    {objects.map(({ objectApiName, records }) => (
      <div key={objectApiName} data-testid={`${testId}-${objectApiName}`} className="ml-5">
        <span className="font-mono">{objectApiName}</span>
        <HandWorkRecords records={records} />
      </div>
    ))}
  </>
);

/** A run that may have written the rows of a call too: what it is, and when. */
function besideWords(
  t: TFunction,
  { action, from, to, unanswered, notRead }: ForgeRunBeside,
): string {
  if (notRead !== undefined) return t('runRemoval.sweep.besideNotRead', { file: notRead });
  const label = action !== undefined ? UNENDED_RUNS[action] : undefined;
  const run = label ? t(label) : (action ?? t('runRemoval.sweep.besideAny'));
  const at = (iso: string | undefined): string =>
    iso === undefined ? t('common.dateUnknown') : shownAt(t, iso);
  if (unanswered) return t('runRemoval.sweep.besideCall', { run, from: at(from) });
  if (to === undefined) return run;
  return from === undefined
    ? t('runRemoval.sweep.besideUntil', { run, to: at(to) })
    : t('runRemoval.sweep.besideBetween', { run, from: at(from), to: at(to) });
}

/**
 * Per object, the records left that hold the values of rows a call sent while
 * another run of this machine may have written them, and which runs: in a
 * list, which names the records, with what to do of them; in the result of the
 * removal of a clone, read before any list, with the org they are left in.
 */
export const CallsBeside: React.FC<{
  objects: ForgeSweepListing['callsBeside'];
  words?: 'runRemoval.sweep.callsBeside' | 'runRemoval.resultCallsBeside';
  testId?: string;
  org?: string;
}> = ({
  objects = [],
  words = 'runRemoval.sweep.callsBeside',
  testId = 'forge-sweep-calls-beside',
  org,
}) => {
  const { t } = useTranslation();
  return (
    <>
      {objects.map(({ objectApiName, count, runs }) => (
        <p
          key={objectApiName}
          data-testid={`${testId}-${objectApiName}`}
          className="text-status-warning wrap-break-word"
        >
          {counted(t, words, count, {
            ...(org !== undefined ? { org } : {}),
            object: objectApiName,
            runs: runs.map((run) => besideWords(t, run)).join(semicolon()),
          })}
        </p>
      ))}
    </>
  );
};

/**
 * What a sweep could not look at, what of the target's automation it could
 * not read, the hand work that refuses it, and what it leaves whatever it is
 * asked: said under its listing and under its result alike.
 */
const SweepNotes: React.FC<{
  notes: Pick<
    ForgeSweepListing,
    'unread' | 'automationGaps' | 'handWork' | 'leftInPlace' | 'refusal' | 'refusalReasons'
  >;
}> = ({ notes }) => {
  const { t } = useTranslation();
  const gaps = notes.automationGaps;
  return (
    <>
      {gaps?.error && (
        <p data-testid="forge-sweep-automation-error" className="text-status-warning">
          {t('runRemoval.sweep.automationError', { reason: gaps.error })}
        </p>
      )}
      {(gaps?.flowsNotRead ?? 0) > 0 && (
        <p data-testid="forge-sweep-flows-not-read" className="text-status-warning">
          {counted(t, 'runRemoval.sweep.flowsNotRead', gaps?.flowsNotRead ?? 0)}
        </p>
      )}
      {(gaps?.triggers ?? 0) > 0 && (
        <p data-testid="forge-sweep-triggers" className="text-status-warning">
          {counted(t, 'runRemoval.sweep.triggers', gaps?.triggers ?? 0)}
        </p>
      )}
      {notes.unread.map((unread) => (
        <p
          key={[unread.objectApiName, unread.code, unread.field].join(' ')}
          data-testid={`forge-sweep-unread-${unread.objectApiName}`}
          className="text-text-secondary wrap-break-word"
        >
          {t('runRemoval.sweep.unread', {
            object: unread.objectApiName,
            reason: unreadReason(t, unread),
          })}
        </p>
      ))}
      {notes.handWork.map((count) => (
        <div
          key={count.objectApiName}
          data-testid={`forge-sweep-hand-work-${count.objectApiName}`}
          className="text-status-warning"
        >
          <p>
            {/* The run's own calls that got no answer may have written them:
                said to be made by hand, they were left as someone's. */}
            {!count.ofCalls
              ? counted(t, 'runRemoval.sweep.handWork', count.count, {
                  object: count.objectApiName,
                })
              : counted(t, 'runRemoval.sweep.handWorkOfCalls', count.count, {
                  object: count.objectApiName,
                  ofCalls: formatNumber(count.ofCalls),
                })}
          </p>
          <HandWorkRecords records={count.records} />
        </div>
      ))}
      {(notes.leftInPlace ?? []).length > 0 && (
        <p data-testid="forge-sweep-left-in-place" className="text-text-secondary wrap-break-word">
          {t('runRemoval.sweep.leftInPlace', { objects: perObject(notes.leftInPlace ?? []) })}
        </p>
      )}
      {notes.refusal !== undefined && (
        <p data-testid="forge-sweep-refusal" className="text-status-warning wrap-break-word">
          {t('runRemoval.sweep.refused', {
            reason: refusalWords(t, notes.refusal, notes.refusalReasons),
          })}
        </p>
      )}
    </>
  );
};

/** Props for {@link SweepKeptTicks}. */
interface SweepKeptTicksProps {
  listing: ForgeSweepListing;
  ticks: SweepTicks;
  onTicksChange: (ticks: SweepTicks) => void;
}

/**
 * The ticks that take what a sweep lists and keeps: what came late, and what
 * is tied to nothing of the run. Either is refused, and its reason said: the
 * first when a run of this machine whose records nothing names wrote by
 * then, the second when hand work or another run of this machine is seen. Its
 * box stays on the page, unticked, so that what is kept keeps saying why.
 */
const SweepKeptTicks: React.FC<SweepKeptTicksProps> = ({ listing, ticks, onTicksChange }) => {
  const { t } = useTranslation();
  const refusalId = useId();
  const lateRefusalId = useId();
  const late = listing.late ?? [];
  const untied = listing.untied?.objects ?? [];
  const refusal = listing.untied?.refusal;
  const refused = refusal !== undefined;
  const { lateRefusal, lateRefusalReasons } = listing;
  const lateRefused = lateRefusal !== undefined;
  const { sweepLate, sweepUntied } = ticks;
  return (
    <>
      {late.length > 0 && (
        <label className={cn('flex items-start gap-2 mt-1', !lateRefused && 'cursor-pointer')}>
          <input
            type="checkbox"
            checked={sweepLate === true && !lateRefused}
            disabled={lateRefused}
            {...(lateRefused ? { 'aria-describedby': lateRefusalId } : {})}
            onChange={(e) =>
              onTicksChange({
                ...(e.target.checked ? { sweepLate: true } : {}),
                ...(sweepUntied ? { sweepUntied } : {}),
              })
            }
            data-testid="forge-sweep-late-tick"
          />
          <span>
            {counted(t, 'runRemoval.sweep.tickLate', totalOf(late), { objects: perObject(late) })}
          </span>
        </label>
      )}
      {late.length > 0 && lateRefused && (
        <p
          id={lateRefusalId}
          data-testid="forge-sweep-late-refused"
          className="ml-5 text-status-warning wrap-break-word"
        >
          {t('runRemoval.sweep.untiedRefused', {
            reason: refusalWords(t, lateRefusal, lateRefusalReasons),
          })}
        </p>
      )}
      <RefusedRecords
        objects={listing.refusedRecords?.late}
        testId="forge-sweep-late-refused-records"
      />
      {untied.length > 0 && (
        <label className={cn('flex items-start gap-2 mt-1', !refused && 'cursor-pointer')}>
          <input
            type="checkbox"
            checked={sweepUntied === true && !refused}
            disabled={refused}
            {...(refused ? { 'aria-describedby': refusalId } : {})}
            onChange={(e) =>
              onTicksChange({
                ...(sweepLate ? { sweepLate } : {}),
                ...(e.target.checked ? { sweepUntied: true } : {}),
              })
            }
            data-testid="forge-sweep-untied-tick"
          />
          <span>
            {counted(t, 'runRemoval.sweep.tickUntied', totalOf(untied), {
              objects: perObject(untied),
            })}
          </span>
        </label>
      )}
      {untied.length > 0 && refused && (
        <p
          id={refusalId}
          data-testid="forge-sweep-untied-refused"
          className="ml-5 text-status-warning wrap-break-word"
        >
          {t('runRemoval.sweep.untiedRefused', {
            reason: refusalWords(t, refusal, listing.untied?.refusalReasons),
          })}
        </p>
      )}
      <RefusedRecords
        objects={listing.refusedRecords?.untied}
        testId="forge-sweep-untied-refused-records"
      />
    </>
  );
};

/** Props for {@link ForgeSweepListingView}. */
export interface ForgeSweepListingViewProps {
  listing: ForgeSweepListing;
  /** The ticks under the list. Absent, what it keeps is listed, and nothing is offered. */
  ticks?: SweepTicks;
  onTicksChange?: (ticks: SweepTicks) => void;
}

/**
 * What a sweep would take, read before anything is deleted: the window and
 * the objects looked at, what it takes with no more asked, per object the
 * records found and how the extension classed them — a few of their names on
 * demand, never an id but for hand work, looked up in the org by it —, the ticks that take what it keeps, what could not be
 * looked at, why the sweep would be refused, and what stays whatever is
 * ticked, and why.
 *
 * Every class is the extension's, read from the listing: this page adds
 * counts up, and tells no record from another.
 */
export const ForgeSweepListingView: React.FC<ForgeSweepListingViewProps> = ({
  listing,
  ticks,
  onTicksChange,
}) => {
  const { t } = useTranslation();
  // A sweep told the run's ties always says what it keeps, if only that it is nothing.
  const told = listing.untied !== undefined;
  const taken = takenWithNoMoreAsked(listing.found);
  const tied = listing.found.some(
    ({ classes, overBound }) => classes !== undefined && !overBound && tiedOf(classes) > 0,
  );
  // A tick takes only where it is offered, and the box of what is tied to
  // nothing takes nothing while it is refused, ticked or not.
  const offered =
    ticks !== undefined && onTicksChange !== undefined && listing.refusal === undefined;
  const ticked = {
    late: offered && ticks.sweepLate === true && listing.lateRefusal === undefined,
    untied: offered && ticks.sweepUntied === true && listing.untied?.refusal === undefined,
  };
  const ownWork = ownWorkKey(listing.found, ticked);
  return (
    <>
      {listing.window && (
        <p data-testid="forge-sweep-window" className="text-text-secondary wrap-break-word">
          {t('runRemoval.sweep.window', {
            from: shownAt(t, listing.window.from),
            to: shownAt(t, listing.window.to),
            objects: namedObjects(t, listing.looked),
          })}
        </p>
      )}
      {(listing.callWindows ?? []).map(({ objectApiName, until }) => (
        <p
          key={objectApiName}
          data-testid={`forge-sweep-call-window-${objectApiName}`}
          className="text-text-secondary wrap-break-word"
        >
          {t('runRemoval.sweep.callWindow', {
            object: objectApiName,
            until: shownAt(t, until),
          })}
        </p>
      ))}
      {told && listing.refusal === undefined && listing.found.length > 0 && (
        <p data-testid="forge-sweep-takes">
          {taken > 0
            ? counted(t, 'runRemoval.sweep.takes', taken)
            : t(tied ? 'runRemoval.sweep.takesNothingChanged' : 'runRemoval.sweep.takesNothing')}
        </p>
      )}
      {listing.found.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {listing.found.map((found) => (
            <li key={found.objectApiName} data-testid={`forge-sweep-found-${found.objectApiName}`}>
              <span className="font-mono">
                {found.overBound
                  ? counted(t, 'runRemoval.sweep.overBound', found.count, {
                      object: found.objectApiName,
                    })
                  : counted(t, 'runRemoval.sweep.found', found.count, {
                      object: found.objectApiName,
                    })}
              </span>
              {found.classes && (
                <p
                  data-testid={`forge-sweep-classes-${found.objectApiName}`}
                  className="ml-3 text-text-secondary"
                >
                  {classParts(t, found.classes).join(' · ')}
                </p>
              )}
              {found.ofCalls !== undefined && (
                <p
                  data-testid={`forge-sweep-of-calls-${found.objectApiName}`}
                  className="ml-3 text-status-warning"
                >
                  {counted(
                    t,
                    // Those known by the values sent are said to be the call's above.
                    found.classes?.ofCall
                      ? 'runRemoval.sweep.ofCallsOthers'
                      : 'runRemoval.sweep.ofCalls',
                    found.ofCalls,
                  )}
                </p>
              )}
              <RedatedByAutomationLine
                redated={redatedIn(found.classes, ticked)}
                userNames={listing.userNames}
                testId={`forge-sweep-redated-by-automation-${found.objectApiName}`}
              />
              <CallRecords found={found} />
              {found.names.length > 0 && found.count > (found.callRecords?.length ?? 0) && (
                <details className="ml-3">
                  <summary className="cursor-pointer text-text-secondary">
                    {t('runRemoval.sweep.names')}
                  </summary>
                  <span className="wrap-break-word">
                    {found.names.join(', ')}
                    {found.count > found.names.length ? ', …' : ''}
                  </span>
                </details>
              )}
            </li>
          ))}
        </ul>
      ) : (
        listing.refusal === undefined && (
          <p data-testid="forge-sweep-none">{t('runRemoval.sweep.none')}</p>
        )
      )}
      {ownWork !== undefined && (
        <p data-testid="forge-sweep-own-work" className="text-status-warning">
          {t(ownWork)}
        </p>
      )}
      {listing.found.some(({ classes }) => (classes?.ofCall ?? 0) > 0) && (
        <p data-testid="forge-sweep-own-work-of-call" className="text-status-warning">
          {t('runRemoval.sweep.ownWorkOfCall')}
        </p>
      )}
      {ticks && onTicksChange && listing.refusal === undefined && (
        <SweepKeptTicks listing={listing} ticks={ticks} onTicksChange={onTicksChange} />
      )}
      {(listing.notLooked ?? []).length > 0 && (
        <p data-testid="forge-sweep-not-looked" className="text-status-warning wrap-break-word">
          {t('runRemoval.sweep.notLooked', {
            objects: namedObjects(t, listing.notLooked ?? []),
          })}
        </p>
      )}
      {listing.muted && (
        <div data-testid="forge-sweep-muted" className="flex flex-col gap-0.5">
          <MuteEntryList
            title={t('automationMute.result.silenced')}
            entries={listing.muted.silenced}
            testId="forge-sweep-muted-silenced"
          />
          <MuteEntryList
            title={t('automationMute.result.stillRan')}
            entries={listing.muted.stillRan}
            testId="forge-sweep-muted-still-ran"
          />
          <p className="text-text-secondary">{t('runRemoval.sweep.noBypass')}</p>
        </div>
      )}
      <CallsBeside objects={listing.callsBeside} />
      <SweepNotes notes={listing} />
      {told && (
        <details data-testid="forge-sweep-stays">
          <summary className="cursor-pointer text-text-secondary">
            {t('runRemoval.sweep.staysTitle')}
          </summary>
          <ul className="ml-3 flex list-disc flex-col gap-0.5">
            {STAYS_KEYS.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
};

/** Props for {@link ForgeRemovalSweep}. */
export interface ForgeRemovalSweepProps {
  /** The run whose removal is being confirmed with a sweep; nothing is read while there is none. */
  forgeId: string | undefined;
  /** The org it wrote to, as the user knows it. */
  org: string;
  /** The ticks under the list: what it keeps, taken too. */
  ticks?: SweepTicks;
  onTicksChange?: (ticks: SweepTicks) => void;
  /** Told what it read, null until it has: what the confirmation reads the automation of. */
  onListing?: (listing: ForgeSweepListing | null) => void;
}

/**
 * What a sweep asked with a removal would take, read as the confirmation's
 * sweep is ticked and listed before the user types the org's name: what the
 * target's automation made for the run, as its user, that the run's id map
 * does not hold, and what it lists and keeps. Read only. The sweep itself
 * reads again once the removal has read the run's records, before its first
 * delete, while the links that tie a record to them are still there: it takes
 * what it can before them, and what a record of theirs points at once they
 * are gone.
 */
export const ForgeRemovalSweep: React.FC<ForgeRemovalSweepProps> = ({
  forgeId,
  org,
  ticks,
  onTicksChange,
  onListing,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const read = useBridgeMutation<SweepAnswer>('forge:undo-sweep:request', {
    responseType: 'forge:undo-sweep:response',
    errorType: 'forge:undo-sweep:error',
    timeoutMs: READ_TIMEOUT_MS,
  });
  const { mutate, reset } = read;
  useEffect(() => {
    if (forgeId) mutate({ forgeId });
    else reset();
  }, [forgeId, mutate, reset]);
  const listing = read.data?.forgeId === forgeId ? (read.data?.listing ?? null) : null;
  useEffect(() => {
    onListing?.(listing);
  }, [listing, onListing]);
  useEffect(() => () => onListing?.(null), [onListing]);

  if (!forgeId) return null;
  let body: React.ReactNode;
  if (read.error) {
    body = (
      <p data-testid="forge-sweep-error" className="text-status-warning">
        {t('runRemoval.sweep.error', {
          org,
          reason: sweepListErrorWords(t, { ...read, error: read.error }),
        })}
      </p>
    );
  } else if (!listing) {
    body = (
      <p data-testid="forge-sweep-loading" className="text-text-secondary">
        {t('runRemoval.sweep.loading', { org })}
      </p>
    );
  } else {
    body = (
      <ForgeSweepListingView
        listing={listing}
        {...(ticks ? { ticks } : {})}
        {...(onTicksChange ? { onTicksChange } : {})}
      />
    );
  }
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-removal-sweep"
      className="mt-2 flex flex-col gap-1 text-[11px] text-text-primary"
    >
      <h4 id={headingId} className="text-[11px] font-semibold">
        {t('runRemoval.sweep.title', { org })}
      </h4>
      {body}
    </section>
  );
};

/** What a sweep kept as changed: since the run, and, apart, by someone else as it still wrote. */
function keptChangedParts(
  t: TFunction,
  {
    keptChanged,
    keptChangedDuring: during = 0,
  }: Pick<ForgeSweepMark, 'keptChanged' | 'keptChangedDuring'>,
): string[] {
  return [
    keptChanged > during ? counted(t, 'runRemoval.resultChanged', keptChanged - during) : '',
    during > 0 ? counted(t, 'runRemoval.resultChangedDuring', during) : '',
  ];
}

/** What became of one object's records in a sweep, the counts that are not zero. */
function sweepParts(t: TFunction, object: ForgeSweepObjectResult): string[] {
  const after = object.afterRemoval ?? 0;
  const under = Math.min(object.afterRemovalUnder ?? 0, after);
  const along = object.withRemoval ?? 0;
  return [
    object.deleted > 0 ? counted(t, 'runRemoval.resultDeleted', object.deleted) : '',
    // Why they went last: the org refuses them while a record of the run names them.
    after - under > 0 ? counted(t, 'runRemoval.sweep.resultAfterRemoval', after - under) : '',
    // Or they hung from a record of the run the org did not take along: no
    // record of the run pointed at them.
    under > 0 ? counted(t, 'runRemoval.sweep.resultAfterRemovalUnder', under) : '',
    object.alreadyGone > 0 ? counted(t, 'runRemoval.resultGone', object.alreadyGone) : '',
    // Why they were gone: the removal deleted the record of the run they hung
    // from, and the org took them along. Said "already gone" alone, a contact
    // role made by hand read as taken by someone else.
    along > 0 ? counted(t, 'runRemoval.sweep.resultWithRemoval', along) : '',
    ...keptChangedParts(t, object),
    // Kept for what someone hung under them since, which would go with them.
    ...removalHeldParts(t, object),
    object.refused > 0 ? counted(t, 'runRemoval.resultRefused', object.refused) : '',
  ].filter(Boolean);
}

/** Props for {@link ForgeRunSweepResult}. */
export interface ForgeRunSweepResultProps {
  result: ForgeSweepResult;
  /** The org it swept, as the user knows it. */
  org: string;
  /** What the users it names are called, by Id: named by their Id where the org did not say. */
  userNames?: Readonly<Record<string, string>> | undefined;
}

/**
 * What a sweep did around the run's records: how it ended, per object what
 * became of the records it found — deleted, those of them that waited for the
 * run's own, already gone, kept as changed since the run, refused with the
 * org's words —, what it found and left, by class, and what it could not look
 * at, or why it was refused. A sweep that took all it was asked to and left
 * what came late, is tied to nothing, or may be hand work, is a success: its
 * first line no longer says that nothing it found is left. One whose reads
 * were cut is none: it says so first when that alone made it partial, and
 * what to do once the org answers.
 */
export const ForgeRunSweepResult: React.FC<ForgeRunSweepResultProps> = ({
  result,
  org,
  userNames,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const heading = useOutcomeFocus<HTMLHeadingElement>(result);
  const left = result.left ?? [];
  const notAllRead = result.status !== 'refused' && sweepNotAllRead(result);
  // Partial for what it could not read alone: none of what it found stays.
  const partialForReads =
    notAllRead &&
    result.status === 'partial' &&
    left.length === 0 &&
    result.objects.every((object) => object.deleted + object.alreadyGone >= object.found);
  const title =
    result.status === 'success' &&
    (left.length > 0 || result.handWork.length > 0 || (result.leftInPlace ?? []).length > 0)
      ? result.objects.some((object) => object.deleted + object.alreadyGone > 0)
        ? 'runRemoval.sweep.resultSuccessLeft'
        : 'runRemoval.sweep.resultTookNothing'
      : partialForReads
        ? 'runRemoval.sweep.resultNotAllRead'
        : RESULT_TITLE_KEYS[result.status];
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-sweep-result"
      className="flex flex-col gap-1 mt-1.5 text-[11px]"
    >
      <h4
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className={cn(
          'text-[11px] font-semibold focus:outline-hidden',
          RESULT_TITLE_CLASSES[result.status],
        )}
      >
        {t(title, { org })}
      </h4>
      <ul className="flex flex-col gap-1">
        {result.objects.map((object) => (
          <li
            key={object.objectApiName}
            data-testid={`forge-sweep-result-${object.objectApiName}`}
            className="text-text-secondary"
          >
            <span className="font-mono text-text-primary">{object.objectApiName}</span>
            {colon()}
            {sweepParts(t, object).join(' · ') || t('runRemoval.sweep.nothing')}
            <RedatedByAutomationLine
              redated={object.redatedByAutomation}
              userNames={userNames}
              testId={`forge-sweep-result-redated-by-automation-${object.objectApiName}`}
            />
            {object.reasons.length > 0 && (
              <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
                {object.reasons.map((reason) => (
                  <li key={reason}>{removalReasonText(reason, t)}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {left.map(({ class: kept, objects, refusal, refusalReasons }) => (
        <div
          key={kept}
          data-testid={`forge-sweep-left-${kept}`}
          className="flex flex-col gap-0.5 wrap-break-word text-status-warning"
        >
          <p>{counted(t, LEFT_KEYS[kept], totalOf(objects), { objects: perObject(objects) })}</p>
          <p>
            {refusal !== undefined
              ? t('runRemoval.sweep.untiedRefused', {
                  reason: refusalWords(t, refusal, refusalReasons),
                })
              : t('runRemoval.sweep.leftTick')}
          </p>
        </div>
      ))}
      {(result.goneAlong ?? []).map(({ class: went, objects }) => (
        <p
          key={went}
          data-testid={`forge-sweep-gone-along-${went}`}
          className="text-text-secondary wrap-break-word"
        >
          {counted(t, GONE_ALONG_KEYS[went], totalOf(objects), {
            objects: perObject(objects),
            org,
          })}
        </p>
      ))}
      <SweepNotes notes={result} />
      {notAllRead && (
        <p data-testid="forge-sweep-read-again" className="text-status-warning wrap-break-word">
          {t('runRemoval.sweep.readAgain', { org })}
        </p>
      )}
    </section>
  );
};

/** Props for {@link ForgeRunSweepMark}. */
export interface ForgeRunSweepMarkProps {
  mark: ForgeSweepMark;
}

/** The line a run that was swept carries: when, what every sweep deleted, what the last one left or could not read. */
export const ForgeRunSweepMark: React.FC<ForgeRunSweepMarkProps> = ({ mark }) => {
  const { t } = useTranslation();
  const parts = [
    counted(t, 'runRemoval.resultDeleted', mark.deleted),
    ...keptChangedParts(t, mark),
    mark.refused > 0 ? counted(t, 'runRemoval.resultRefused', mark.refused) : '',
    (mark.notRead ?? 0) > 0 ? counted(t, 'runRemoval.sweep.markNotRead', mark.notRead ?? 0) : '',
  ].filter(Boolean);
  return (
    <p data-testid="forge-sweep-mark" className="text-[10px] text-text-secondary">
      {t('runRemoval.sweep.sweptOn', {
        date: formatStoredDate(mark.sweptAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
      })}{' '}
      {parts.join(' · ')}
    </p>
  );
};
