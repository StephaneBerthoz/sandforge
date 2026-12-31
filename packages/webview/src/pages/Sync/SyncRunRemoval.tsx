import React, { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Square, Trash2 } from 'lucide-react';
import type {
  CallStaysWhy,
  CallUnchecked,
  ForgeRemovalStep,
  ForgeRemovalSteps,
  ForgeSweepListing,
  ForgeTargetAutomation,
  RewoundMark,
  RunRemovalCall,
  SyncRemovalRefusalCode,
  SyncRemovalResult,
  SyncRemoveMaskingsResponse,
  SyncRunRemovalInfo,
} from '@sandforge/shared';
import {
  backAfterRemoval,
  firedOnRemovalStepsOf,
  mutePlanOf,
  removalStepsBypassesOf,
  removalStepsWrites,
  sweepTakenObjects,
  orgDisplayName,
  aliasWordOf,
  ALIAS_PLACEHOLDER,
  commandLineOf,
} from '@sandforge/shared';
import { withColon } from '../../i18n/typography';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { useOrgStore } from '../../stores/useOrgStore';
import { useNoteRunDeletion, type RunDeletion } from '../../stores/useRunDeletionStore';
import { useBridgeMutation, type BridgeMutationState } from '../../hooks/useBridgeMutation';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { ActNotesPart } from '../../components/ui/ActNotesPart';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import {
  MASKINGS_AHEAD_TIMEOUT_MS,
  MaskingsAheadNote,
} from '../../components/ui/MaskingsAheadNote';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import {
  RestoredResult,
  UndeletedResult,
  type RestoredResultWords,
  type UndeletedResultWords,
} from '../../components/ui/RestoredResults';
import { UnreadJobsEnded } from '../../components/ui/UnreadJobsEnded';
import {
  ForgeRunRemovalMark,
  ForgeRunRemovalPlan,
  ForgeRunRemovalResult,
  removalConfirmLabel,
} from '../Forge/ForgeRunRemovalView';
import { syncRemovalTitleKey } from './syncRemovalTitle';
import {
  ForgeSweepListingView,
  foundNothingLeft,
  useRemovalSweep,
  useSweepLeft,
  type SweepTicks,
} from '../Forge/ForgeRemovalSweep';
import { callNamedOf, removalErrorShown } from '../Forge/removalRefusalWords';
import { sweepListErrorWords } from '../Forge/sweepListErrorWords';
import {
  DELETE_WHEN_KEYS,
  REMOVAL_STEPS_WORDS,
  RemovalAutomationView,
  type RemovalAutomationShown,
} from '../Forge/ForgeRemovalAutomation';
import { useOperationCancel } from '../../hooks/useOperationCancel';
import { useWorkFocus } from '../../hooks/useOutcomeFocus';
import { AutomationMuteBox } from '../../components/ui/AutomationMuteBox';
import { CallStaysReason } from '../../components/ui/CallStaysReason';
import { RunIdsFile } from '../../components/ui/RunIdsFile';

/**
 * How long a removal may keep the card waiting: Production Guard may wait on a
 * person, and a run can have created many records.
 */
const REMOVAL_TIMEOUT_MS = 1_800_000;

/** Where every answer about a removal that is not one comes. */
const ERROR_CHANNEL = 'sync:remove:error';

/** How long the read of what a sweep would take may take: the target's automation, then one read per object. */
const SWEEP_READ_TIMEOUT_MS = 150_000;

/** How long the read of what the removal fires may take: the extension gives up after 60 seconds. */
export const RUN_REMOVAL_AUTOMATION_TIMEOUT_MS = 90_000;

/** What the card says of a removal that cannot run, by why. */
const REFUSAL_KEYS: Record<SyncRemovalRefusalCode, string> = {
  GUARD_BLOCKED: 'runRemoval.sync.refusedGuard',
  NO_GUARD: 'runRemoval.sync.refusedNoGuard',
  ORG_GONE: 'runRemoval.sync.refusedOrgGone',
  RUNNING: 'runRemoval.sync.refusedRunning',
};

/** The key of a refusal kept with a run: of a run still writing, in this window or another. */
export function refusalKeyOf(code: SyncRemovalRefusalCode, elsewhere: boolean | undefined): string {
  return code === 'RUNNING' && elsewhere
    ? 'runRemoval.refused.runningElsewhere'
    : REFUSAL_KEYS[code];
}

/** What `sync:remove` answers. */
interface RemoveAnswer {
  result: SyncRemovalResult;
  operationId: string;
}

/** What `sync:remove:sweep` answers. */
interface SweepAnswer {
  runId: string;
  listing: ForgeSweepListing;
  /** The call the run names, as the list left it: settled once it found nothing of it. */
  call?: SweepListCallShown;
}

/** The module whose run a card takes back: its testids, and the command line it names. */
export type RemovalModule = 'sync' | 'seed';

/**
 * What a card says of a call its run left open, each by the key of its text.
 * A page gives its own: a Sync run's names the next run of its configuration,
 * which stays refused for the call, and a seed has none; and neither page
 * loads the other's English for it.
 */
export type RemovalCallKeys = Record<
  'settled' | 'settledByList' | 'stillNamed' | 'unswept' | 'unchecked' | 'uncheckedUser' | 'judged',
  string
>;

const SYNC_CALL_KEYS: RemovalCallKeys = {
  settled: 'runRemoval.sync.callSettled',
  settledByList: 'runRemoval.sync.callSettledByList',
  stillNamed: 'runRemoval.sync.callStillNamed',
  unswept: 'runRemoval.sync.callUnswept',
  unchecked: 'runRemoval.sync.callUnchecked',
  uncheckedUser: 'runRemoval.sync.callUncheckedUser',
  judged: 'runRemoval.sync.callJudged',
};

/**
 * Whether the person judges what a sweep looked through and could not: what
 * the call or someone made in its window, or a call the sweep could not place.
 */
function isJudged(why: CallUnchecked | undefined): boolean {
  return why === 'handWork' || why === 'unplaced';
}

/** What the command that settles a call at the person's word is said with, by why no sweep does. */
function wordKeyOf(why: CallUnchecked | undefined, keys: RemovalCallKeys): string {
  if (isJudged(why)) return keys.judged;
  return why === 'userUnknown' ? keys.uncheckedUser : keys.unchecked;
}

/**
 * The command that settles at the person's word a call no sweep settles
 * (`--accept-unread-call`), as the card gives a job's: nothing of the run
 * left in the org dates its window, or what is there may be someone's work.
 * The next run of the configuration stays refused until it is settled.
 */
const UncheckedCall: React.FC<{
  object: string;
  unchecked: { at: string; runFile: string; why?: CallUnchecked };
  targetWord: string;
  org: string;
  module?: RemovalModule;
  keys?: RemovalCallKeys;
}> = ({ object, unchecked, targetWord, org, module = 'sync', keys = SYNC_CALL_KEYS }) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-0.5" data-testid={`${module}-removal-call-unchecked`}>
      <p className="text-[11px] text-status-warning">
        {t(wordKeyOf(unchecked.why, keys), { object, org })}
      </p>
      <code className="text-[10px] font-mono text-text-primary wrap-break-word">
        {`sandforge ${module} --remove ${quotedPath(unchecked.runFile)} --target ${targetWord} --accept-unread-call ${object}@${unchecked.at}`}
      </code>
      {targetWord === ALIAS_PLACEHOLDER && (
        <p className="text-[10px] text-text-secondary">{t('asCode.noAlias', { org })}</p>
      )}
    </div>
  );
};

/**
 * What the removal made of the call its run stopped during, under its
 * result: settled by its sweep, or still named with why and what takes it; of
 * a call no sweep settles, the command line that settles it at the person's
 * word, under what the sweep found when the person has to look at it first.
 */
export const RemovalCallSaid: React.FC<{
  call: RunRemovalCall;
  targetWord: string;
  org: string;
  module: RemovalModule;
  keys: RemovalCallKeys;
}> = ({ call, targetWord, org, module, keys }) => {
  const { t } = useTranslation();
  const word = call.unchecked && (
    <UncheckedCall
      object={call.objectApiName}
      unchecked={call.unchecked}
      targetWord={targetWord}
      org={org}
      module={module}
      keys={keys}
    />
  );
  if (call.unchecked && !isJudged(call.unchecked.why)) {
    return (
      <div className="flex flex-col gap-0.5" data-testid={`${module}-removal-call`}>
        {/* No sweep can check it: what the sweep or a deletion would do is not said. */}
        {word}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-0.5" data-testid={`${module}-removal-call`}>
      <p className={`text-[11px] ${call.settled ? 'text-text-secondary' : 'text-status-warning'}`}>
        {/* Why it stays named is said below: the sweep refused, a window too
            short, the org's clock, what is left and what takes it. */}
        {t(call.settled ? keys.settled : call.unswept ? keys.unswept : keys.stillNamed, {
          call: callNamedOf(t, call),
          org,
        })}
      </p>
      {!call.settled && !call.unswept && (
        <CallStaysReason why={call.why} said={call.said} call={call} org={org} />
      )}
      {word}
    </div>
  );
};

/** The call the run names, as the confirmation's list of its sweep left it. */
export interface SweepListCallShown {
  objectApiName: string;
  rows: number;
  settled: boolean;
  broke?: true;
  gone?: number;
  unchecked?: { at: string; runFile: string; why?: CallUnchecked };
  /** Set while the org may still be running it: when the list may settle it. */
  retryAt?: string;
  /** Set when the list could not read what tells what is left of it. */
  why?: CallStaysWhy;
}

/**
 * The call the list of a sweep settled, as `--sweep-list` settles it: said
 * as the list found it, no sweep having run; of one no sweep settles, the
 * command line that settles it at the person's word; of one the org may still
 * be running, that the list does not say all of it, and from when it does; of
 * one it could not read, why, and what reads it again.
 */
export const SweepListCall: React.FC<{
  call: SweepListCallShown;
  targetWord: string;
  org: string;
  module: RemovalModule;
  keys: RemovalCallKeys;
}> = ({ call, targetWord, org, module, keys }) => {
  const { t } = useTranslation();
  return (
    <>
      {call.unchecked && (
        <UncheckedCall
          object={call.objectApiName}
          unchecked={call.unchecked}
          targetWord={targetWord}
          org={org}
          module={module}
          keys={keys}
        />
      )}
      {call.retryAt !== undefined && (
        <p data-testid={`${module}-sweep-call-running`} className="text-status-warning">
          {t('runRemoval.sweep.callRunning', {
            call: callNamedOf(t, call),
            org,
            at: formatStoredDate(call.retryAt, 'yyyy-MM-dd HH:mm:ss') ?? t('common.dateUnknown'),
          })}
        </p>
      )}
      {call.why && (
        <div data-testid={`${module}-sweep-call-unread`}>
          <CallStaysReason why={call.why} said="" call={call} org={org} />
        </div>
      )}
      {call.settled && (
        <p data-testid={`${module}-sweep-call-settled`} className="text-text-secondary">
          {t(keys.settledByList, { call: callNamedOf(t, call) })}
        </p>
      )}
    </>
  );
};

/**
 * The Bulk API jobs of a run no line of its file answers, each with what
 * settles it: one still running is waited for, read back by its id as the
 * run is listed again; one the org can no longer be asked about is accepted
 * from the command line, which the card gives. A job is no sweep's to settle.
 */
export const RunJobsLeft: React.FC<{
  jobs: ReadonlyArray<{
    objectApiName: string;
    rows: number;
    job: string;
    state?: 'running' | 'unread';
  }>;
  runFile: string | undefined;
  targetWord: string;
  org: string;
  module: RemovalModule;
}> = ({ jobs, runFile, targetWord, org, module }) => {
  const { t } = useTranslation();
  return (
    <>
      {jobs.map((job) =>
        job.state === 'running' ? (
          <p
            key={job.job}
            className="text-[11px] text-status-warning"
            data-testid={`${module}-removal-job-${job.job}`}
          >
            {t('runRemoval.sync.jobRunning', { job: job.job, object: job.objectApiName, org })}
          </p>
        ) : (
          <div
            key={job.job}
            className="flex flex-col gap-0.5"
            data-testid={`${module}-removal-job-${job.job}`}
          >
            <p className="text-[11px] text-status-warning">
              {t('runRemoval.sync.jobUnanswered', {
                count: job.rows,
                formatted: formatNumber(job.rows),
                object: job.objectApiName,
                job: job.job,
              })}
            </p>
            {runFile !== undefined && (
              <>
                <code className="text-[10px] font-mono text-text-primary wrap-break-word">
                  {`sandforge ${module} --remove ${quotedPath(runFile)} --target ${targetWord} --accept-unread-job ${job.job}`}
                </code>
                {targetWord === ALIAS_PLACEHOLDER && (
                  <p className="text-[10px] text-text-secondary">{t('asCode.noAlias', { org })}</p>
                )}
              </>
            )}
          </div>
        ),
      )}
    </>
  );
};

/** What the card says of the call of a run whose target allows no delete. */
const SYNC_PRODUCTION_CALL_KEYS = {
  list: 'runRemoval.sync.callProduction',
  word: 'runRemoval.sync.callProductionWord',
} as const;

/**
 * Of a run whose target allows no delete, the command line that settles the
 * call it names: no sweep of the page's can, and the next run of the
 * configuration stays refused until one does. Offered the removal instead,
 * the page led to a sweep Production Guard refused, and its card to deleting
 * by hand in production.
 *
 * Its list, which looks through the call's window for what the run's user
 * created there and settles the call once nothing of it is left; or, of a run
 * whose user nothing tells (`userUntold`), whose list is refused for it, the
 * word that settles the call at the person's own (`--accept-unread-call`),
 * which takes nothing else back. Given the list for such a run, the card
 * promised a settlement the list never made. A seed's card gives its own
 * words: no next run waits on its call.
 */
export const ProductionCall: React.FC<{
  call: NonNullable<SyncRunRemovalInfo['inFlight']>;
  userUntold: boolean;
  runFile: string;
  targetWord: string;
  org: string;
  module?: RemovalModule;
  keys?: Readonly<Record<'list' | 'word', string>>;
}> = ({
  call,
  userUntold,
  runFile,
  targetWord,
  org,
  module = 'sync',
  keys = SYNC_PRODUCTION_CALL_KEYS,
}) => {
  const { t } = useTranslation();
  const word = userUntold && call.at !== undefined;
  return (
    <div className="flex flex-col gap-0.5" data-testid={`${module}-removal-call-production`}>
      <p className="text-[11px] text-status-warning">
        {t(word ? keys.word : keys.list, { call: callNamedOf(t, call), org })}
      </p>
      <code className="text-[10px] font-mono text-text-primary wrap-break-word">
        {`sandforge ${module} --remove ${quotedPath(runFile)} --target ${targetWord} ` +
          (word ? `--accept-unread-call ${call.objectApiName}@${call.at}` : '--sweep-list')}
      </code>
      {targetWord === ALIAS_PLACEHOLDER && (
        <p className="text-[10px] text-text-secondary">{t('asCode.noAlias', { org })}</p>
      )}
    </div>
  );
};

/** What `sync:remove:automation` and `seed:remove:automation` answer. */
export interface RunRemovalAutomationAnswer {
  runId: string;
  automation: ForgeTargetAutomation;
  steps: ForgeRemovalSteps;
}

/** Why a step of the removal other than its delete writes the record it fires on. */
const STEP_KEYS: Readonly<Record<Exclude<ForgeRemovalStep, 'delete'>, string>> = {
  bringBack: 'runRemoval.automation.broughtBack',
  // Relations of contacts to other accounts alone: a rewind makes again more, in words of its own.
  recreate: 'runRemoval.automation.madeAgain',
  giveBack: 'orgAutomation.removal.givenBack',
  setToDraft: 'orgAutomation.removal.drafted',
};

/**
 * What the target runs as the removal takes the run back, read as the
 * confirmation opens and listed before the user types the org's name, step
 * by step as the removal writes: the Apex triggers that run after an
 * undelete as it brings back from the recycle bin what the run deleted, what
 * fires as it gives back what the run wrote over and as it sets an activated
 * order back to Draft, then before and after each delete. A removal brought
 * records back from the recycle bin, and nothing said what their
 * `after undelete` triggers would run. Read again when the user asks; the
 * read shown stays until the answer lands. A removal of every record the run
 * created (`again`) reads what fires on the objects of each. Where a bypass
 * silences something of it, the box that mutes it for the removal is offered
 * under it, planned from the same steps. What a sweep ticked with the removal
 * deletes counts among its deletes, read again as the ticks change it.
 *
 * A Seed run's removal is confirmed so too, read on its own channel
 * (`read`): its confirmation read nothing of what its deletes fire, and
 * offered the mute without saying what it would silence.
 */
export const RunRemovalAutomation: React.FC<{
  /** The read of what the removal fires, on the channel of the page's module. */
  read: BridgeMutationState<RunRemovalAutomationAnswer>;
  runId: string;
  org: string;
  targetOrgId: string;
  again: boolean;
  /** The objects a sweep ticked with the removal deletes records of. */
  sweptObjects: readonly string[];
  mute: { checked: boolean; onChange: (checked: boolean) => void };
  testId: string;
  /** The mute box's: each page keeps its own. */
  muteTestId: string;
}> = ({ read, runId, org, targetOrgId, again, sweptObjects, mute, testId, muteTestId }) => {
  const { mutate } = read;
  // A new request clears the answer it waits on: the last one is shown
  // meanwhile.
  const [lastRead, setLastRead] = useState<RunRemovalAutomationAnswer | null>(null);
  // By value: a new list of the same objects reads nothing again.
  const swept = sweptObjects.join(',');
  const readAgain = useCallback(
    () =>
      mutate({
        runId,
        ...(again ? { again: true } : {}),
        ...(swept !== '' ? { sweptObjects: swept.split(',') } : {}),
      }),
    [runId, again, swept, mutate],
  );
  useEffect(() => {
    setLastRead(null);
  }, [runId, again]);
  useEffect(() => {
    readAgain();
  }, [readAgain]);
  useEffect(() => {
    if (read.data) setLastRead(read.data);
  }, [read.data]);
  const answer = read.data ?? lastRead;
  const shown: RemovalAutomationShown | undefined =
    answer && answer.runId === runId
      ? {
          automation: answer.automation,
          entries: firedOnRemovalStepsOf(answer.automation, answer.steps).map((fired) => ({
            part: fired.step,
            fired,
            whyKey: fired.step === 'delete' ? DELETE_WHEN_KEYS[fired.when] : STEP_KEYS[fired.step],
          })),
          bypasses: removalStepsBypassesOf(answer.automation, answer.steps),
        }
      : undefined;
  const offer =
    shown && answer ? mutePlanOf(answer.automation, removalStepsWrites(answer.steps)) : null;
  return (
    <RemovalAutomationView
      testId={testId}
      org={org}
      targetOrgId={targetOrgId}
      words={REMOVAL_STEPS_WORDS}
      shown={shown}
      error={read.error}
      reading={read.loading}
      onReadAgain={readAgain}
      after={
        <AutomationMuteBox
          offer={offer}
          checked={mute.checked}
          onChange={mute.onChange}
          org={org}
          testId={muteTestId}
        />
      }
    />
  );
};

/**
 * What a sweep asked with the removal would take, read as the confirmation's
 * sweep is ticked and listed before the user types the org's name: what the
 * target's automation made for the run, as its user, that the run did not
 * write, what it keeps and the ticks that take that too — Forge's sweep,
 * listed as Forge lists it, in its words. Read only; the sweep reads again as
 * the removal begins, and takes what it can before the run's records go.
 */
const SyncRemovalSweep: React.FC<{
  runId: string;
  org: string;
  /** What the command line names the target by: its alias of its own, or `<alias>`. */
  targetWord: string;
  ticks: SweepTicks;
  onTicksChange: (ticks: SweepTicks) => void;
  /**
   * Told what it read, null until it has, and whether the list settled the
   * call the run names: what the confirmation reads the automation of, and
   * whether anything is left for it to take.
   */
  onListing: (listing: ForgeSweepListing | null, callSettled: boolean) => void;
}> = ({ runId, org, targetWord, ticks, onTicksChange, onListing }) => {
  const { t } = useTranslation();
  const headingId = useId();
  const read = useBridgeMutation<SweepAnswer>('sync:remove:sweep', {
    responseType: 'sync:remove:sweep:response',
    errorType: 'sync:remove:sweep:error',
    timeoutMs: SWEEP_READ_TIMEOUT_MS,
  });
  const { mutate } = read;
  useEffect(() => {
    mutate({ runId });
  }, [runId, mutate]);
  const listing = read.data?.runId === runId ? (read.data?.listing ?? null) : null;
  const callSettled = listing !== null && read.data?.call?.settled === true;
  useEffect(() => {
    onListing(listing, callSettled);
  }, [listing, callSettled, onListing]);
  useEffect(() => () => onListing(null, false), [onListing]);

  let body: React.ReactNode;
  if (read.error) {
    body = (
      <p data-testid="sync-sweep-error" className="text-status-warning">
        {t('runRemoval.sweep.error', {
          org,
          reason: sweepListErrorWords(t, { ...read, error: read.error }),
        })}
      </p>
    );
  } else if (!listing) {
    body = (
      <p data-testid="sync-sweep-loading" className="text-text-secondary">
        {t('runRemoval.sweep.loading', { org })}
      </p>
    );
  } else {
    const call = read.data?.call;
    body = (
      <>
        {call && (
          <SweepListCall
            call={call}
            targetWord={targetWord}
            org={org}
            module="sync"
            keys={SYNC_CALL_KEYS}
          />
        )}
        <ForgeSweepListingView listing={listing} ticks={ticks} onTicksChange={onTicksChange} />
      </>
    );
  }
  return (
    <section
      aria-labelledby={headingId}
      data-testid="sync-removal-sweep"
      className="mt-2 flex flex-col gap-1 text-[11px] text-text-primary"
    >
      <h4 id={headingId} className="text-[11px] font-semibold">
        {t('runRemoval.sweep.title', { org })}
      </h4>
      {body}
    </section>
  );
};

/** The jobs a removal left records to that the org cannot be asked about. */
function jobsWaitedFor({ undeleted = [], restored = [] }: SyncRemovalResult): string[] {
  return [...new Set([...undeleted, ...restored].flatMap(({ unreadJobs }) => unreadJobs ?? []))];
}

/** What the card says of what a removal gave back of what the run wrote over. */
const RESTORED_WORDS: RestoredResultWords = {
  title: 'runRemoval.sync.restoredTitle',
  restored: 'runRemoval.sync.restored',
  keptChanged: 'runRemoval.sync.restoredKeptChanged',
  keptChangedDuring: 'runRemoval.sync.restoredKeptChangedDuring',
  alreadyGone: 'runRemoval.sync.restoredGone',
  refused: 'runRemoval.sync.restoredRefused',
  notKept: 'runRemoval.sync.restoredNotKept',
  notReached: 'runRemoval.sync.restoredNotReached',
  restoredWithout: 'runRemoval.sync.restoredWithout',
  underway: 'runRemoval.sync.restoredUnderway',
  underwayUntil: 'runRemoval.sync.restoredUnderwayUntil',
};

/** What the card says of what a removal brought back from the recycle bin of what the run deleted. */
const UNDELETED_WORDS: UndeletedResultWords = {
  title: 'runRemoval.sync.undeletedTitle',
  undeleted: 'runRemoval.sync.undeleted',
  madeAgain: 'runRemoval.sync.undeletedMadeAgain',
  alreadyBack: 'runRemoval.sync.undeletedAlreadyBack',
  goneForGood: 'runRemoval.sync.undeletedGone',
  refused: 'runRemoval.sync.restoredRefused',
  notReached: 'runRemoval.sync.restoredNotReached',
  underway: 'runRemoval.sync.undeletedUnderway',
  underwayUntil: 'runRemoval.sync.undeletedUnderwayUntil',
  along: 'runRemoval.sync.undeletedAlong',
  alongUnread: 'runRemoval.sync.undeletedAlongUnread',
};

/**
 * The later runs of the same target that wrote the run's records again: until
 * each is removed, this run's removal reads those records as changed since
 * it, and removed after it, the later one gives them back this run's values.
 */
const SyncWrittenAgain: React.FC<{
  writtenAgain: NonNullable<SyncRunRemovalInfo['writtenAgain']>;
  testId: string;
}> = ({ writtenAgain, testId }) => {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col gap-0.5" data-testid={testId}>
      {writtenAgain.map((later) => (
        <li key={later.runId} className="text-[11px] text-text-primary">
          {t('runRemoval.sync.writtenAgain', {
            count: later.records,
            formatted: formatNumber(later.records),
            // A session of the Real-Time tab runs under no configuration.
            config: later.realtime ? t('runRemoval.sync.realtimeSession') : later.configName,
            date: formatStoredDate(later.startedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
          })}
        </li>
      ))}
    </ul>
  );
};

/**
 * What the card is about, by what the run left to take back: a run that
 * created nothing and only wrote over records gives them back, and one that
 * only deleted brings them back; the card, its button and its confirmation
 * said "What this run created" for every run.
 */
type RemovalKind = 'created' | 'overwritten' | 'deleted';

/** The words of the card, its button and its confirmation, by {@link RemovalKind}. */
const KIND_KEYS: Record<RemovalKind, { title: string; remove: string; removeTitle: string }> = {
  created: {
    title: 'runRemoval.sync.title',
    remove: 'runRemoval.sync.remove',
    removeTitle: 'runRemoval.sync.removeTitle',
  },
  overwritten: {
    title: 'runRemoval.sync.titleOverwritten',
    remove: 'runRemoval.sync.removeOverwritten',
    removeTitle: 'runRemoval.sync.removeTitleOverwritten',
  },
  deleted: {
    title: 'runRemoval.sync.titleDeleted',
    remove: 'runRemoval.sync.removeDeleted',
    removeTitle: 'runRemoval.sync.removeTitleDeleted',
  },
};

/** What the card is about: see {@link RemovalKind}. */
function kindOf(kept: SyncRunRemovalInfo): RemovalKind {
  if (kept.created > 0) return 'created';
  if ((kept.overwritten ?? 0) > 0) return 'overwritten';
  if ((kept.deleted ?? 0) > 0) return 'deleted';
  return 'created';
}

/**
 * The confirmation's account of what the removal does, as the run left it:
 * what it gives back first when it gives some back; that the records it
 * updated keep their new values only for a run that kept none of them,
 * written before runs kept what they wrote over. A run whose values an
 * earlier removal had all given back said it too.
 */
function descriptionKey(kept: SyncRunRemovalInfo, kind: RemovalKind): string {
  if ((kept.putBack ?? []).length > 0) {
    return kind === 'overwritten'
      ? 'runRemoval.sync.removeDescriptionPutBackOnly'
      : 'runRemoval.sync.removeDescriptionPutBack';
  }
  if (kind === 'deleted') return 'runRemoval.sync.removeDescriptionDeleted';
  if (kept.overwritten === undefined) return 'runRemoval.sync.removeDescription';
  return 'runRemoval.sync.removeDescriptionCreated';
}

/**
 * The confirmation's account whole, a paragraph per rule: with whom it reads as
 * the target's automation, what keeps a record it would, whose changes it
 * cannot tell from the run's, and what goes from under a record it keeps, for
 * the runs that wrote over or created some. Under Details: what goes and what
 * stays is said first. A run that only deleted has it said in one line.
 */
function detailsOf(
  t: TFunction,
  kept: SyncRunRemovalInfo,
  kind: RemovalKind,
  bringsBack: boolean,
  org: string,
): string[] {
  if (kind === 'deleted') return [];
  return [
    ...(bringsBack ? ['runRemoval.sync.removeBringBack'] : []),
    descriptionKey(kept, kind),
    'runRemoval.sync.changedRule',
    'runRemoval.sync.sameUserRule',
    ...(kind === 'created' ? ['runRemoval.sync.underKeptRule'] : []),
  ].map((key) => t(key, { org }));
}

/** What the removal does to a run's records, in the order its question says it. */
type RemovalAct = 'deletes' | 'givesBack' | 'bringsBack';

/** The sentence each {@link RemovalAct} opens its list with. */
const ACT_WORDS: Readonly<Record<RemovalAct, string>> = {
  deletes: 'runRemoval.question.deletes',
  givesBack: 'runRemoval.question.givesBack',
  bringsBack: 'runRemoval.question.bringsBack',
};

/**
 * What stays in the org, and why. Nothing is deleted by the removal of a run
 * none of whose own records is left, but by its sweep; and what the run wrote
 * over keeps its values where none is given back.
 */
function staysOf(
  t: TFunction,
  kept: SyncRunRemovalInfo,
  acts: readonly RemovalAct[],
  sweep: boolean,
  org: string,
): string {
  if (!acts.includes('deletes') && acts.includes('givesBack') && !sweep) {
    return t('runRemoval.question.keepsValues');
  }
  const wroteOver = kept.overwritten === undefined || kept.overwritten > 0;
  return [
    t('runRemoval.question.stays', { org }),
    ...(wroteOver && !acts.includes('givesBack')
      ? [t('runRemoval.question.overwrittenStays')]
      : []),
  ].join(' ');
}

/**
 * What the confirmation's button says: the act and its size. The removal of a
 * run that created nothing deletes none of the records it counts: its button
 * says a deletion only for the sweep, once that is ticked. One that wrote over
 * or deleted records as well as created some does more than delete: "Delete 3
 * records" would say less than it does.
 */
function confirmLabelOf(
  t: TFunction,
  removing: ReadonlyArray<{ objectApiName: string; count: number }>,
  putBack: ReadonlyArray<{ count: number }>,
  bringBack: ReadonlyArray<{ count: number; madeAgain?: number }>,
  sweep: boolean,
): string {
  const total = (objects: ReadonlyArray<{ count: number; madeAgain?: number }>): number =>
    objects.reduce((sum, { count, madeAgain = 0 }) => sum + count + madeAgain, 0);
  const back = total(putBack) + total(bringBack);
  // Of records none of which may come back, no count to bring back.
  if (back === 0 && removing.length === 0 && bringBack.length > 0 && !sweep) {
    return t('runRemoval.sync.removeDeleted');
  }
  if (back === 0) return removalConfirmLabel(t, removing, sweep);
  const count = total(removing) + back;
  const options = { count, formatted: formatNumber(count) };
  if (removing.length > 0) {
    return t(
      sweep ? 'runRemoval.sync.confirmTakeBackSweep' : 'runRemoval.sync.confirmTakeBack',
      options,
    );
  }
  if (putBack.length > 0) {
    return t(
      sweep ? 'runRemoval.sync.confirmGiveBackSweep' : 'runRemoval.sync.confirmGiveBack',
      options,
    );
  }
  return t(
    sweep ? 'runRemoval.sync.confirmBringBackSweep' : 'runRemoval.sync.confirmBringBack',
    options,
  );
}

/** What the removals of a run did of what it wrote, for its results to say it. */
function deletionOf(
  kept: SyncRunRemovalInfo,
  rewound: RewoundMark | undefined,
): RunDeletion | 'none' {
  const { removed } = kept;
  if (!removed || backAfterRemoval(rewound, removed.removedAt)) return 'none';
  const left =
    // A call left open may have written records no count here holds.
    kept.inFlight !== undefined ||
    kept.left.length > 0 ||
    (kept.putBack ?? []).length > 0 ||
    (kept.bringBack ?? []).length > 0 ||
    (kept.putBackNotKept ?? 0) > 0 ||
    (kept.deletedNotComingBack ?? 0) > 0;
  const gaveBack = (kept.overwritten ?? 0) > 0 || (kept.deleted ?? 0) > 0;
  return {
    at: removed.removedAt,
    whole: !left,
    ...(gaveBack ? { gaveBack: true } : {}),
    ...(kept.inFlight ? {} : { callSettled: true }),
  };
}

/** Props for {@link SyncRunRemoval}. */
export interface SyncRunRemovalProps {
  /** The run, by the id its creations are kept under (`SyncRunCreated.runId`). */
  runId: string;
  /** Test id of the card. */
  testId?: string;
  /** The mark of the rewind that took the run back, when one did: see {@link backAfterRemoval}. */
  rewound?: RewoundMark;
}

/**
 * What a Sync run created, and its removal: from the history entry of a run,
 * from the results of the run just made, or for a run a closed window stopped.
 *
 * What the run created is read from what it kept — nothing is asked of the
 * org until a removal's confirmation opens, and reads what the target runs as
 * the removal writes. The removal takes what the run created
 * and nothing else: the records it inserted, or upserted where the target
 * held none, and the files it created. A record it wrote over — an update,
 * an upsert that found it — is given back first the values it held before
 * the run, which the run kept, unless it changed since — and,
 * when asked, sweeps first what the target's automation created during the
 * run, as its user: a flow that opens a task on each contact left those tasks
 * behind. The confirmation names the org, typed, and the records per object;
 * a record changed since the run stays unless included. Where Production Guard allows
 * no delete — a production org, as a Forge run's removal reads it — nothing
 * is offered, and the card says why. A removal under way can be stopped from the
 * card, as from Live Operations, between two calls to the org; what it left
 * is offered again.
 *
 * A run whose removal found what it created gone — a checkpoint's rewind had
 * deleted it — and whose rewind was undone since has it back in the target,
 * and its card said nothing was left: it says so, and offers to remove again
 * every record and file the run created, the undo having dated them as
 * changed since the run, which stay unless included.
 */
export const SyncRunRemoval: React.FC<SyncRunRemovalProps> = ({ runId, testId, rewound }) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const [confirming, setConfirming] = useState(false);
  const [includeChanged, setIncludeChanged] = useState(false);
  const { sweep, setSweep, ticks, setTicks, asked } = useRemovalSweep();
  /** What the sweep's list says, while it is shown: what fires as its records go is read with the run's. */
  const [sweepListing, setSweepListing] = useState<ForgeSweepListing | null>(null);
  /**
   * Set, until the confirmation closes, once its list settled the call the
   * run names: whether that list says nothing else of the run is left.
   */
  const [settledByList, setSettledByList] = useState<{ nothingLeft: boolean } | null>(null);
  /** The jobs the person said have ended, which the removal asked next waits for no more. */
  const [endedJobs, setEndedJobs] = useState<string[]>([]);
  /** The confirmation's box: the removal mutes what it fires, through the target's own bypass. */
  const [muteAutomation, setMuteAutomation] = useState(false);
  const info = useBridgeQuery<{ info: SyncRunRemovalInfo | null }>(
    'sync:removal:info',
    { runId },
    { errorType: ERROR_CHANNEL },
  );
  const removal = useBridgeMutation<RemoveAnswer>('sync:remove', {
    responseType: 'sync:remove:response',
    errorType: ERROR_CHANNEL,
    timeoutMs: REMOVAL_TIMEOUT_MS,
  });
  /** What its sweep's last list showed that no removal has taken, offered while nothing else is. */
  const {
    left: sweepLeft,
    notAllRead: sweepUnread,
    note: noteListing,
  } = useSweepLeft(runId, removal.data?.result);
  const takeListing = useCallback(
    (listing: ForgeSweepListing | null, settled: boolean): void => {
      setSweepListing(listing);
      if (listing) noteListing(listing);
      if (listing && settled) setSettledByList({ nothingLeft: foundNothingLeft(listing) });
    },
    [noteListing],
  );
  // What the removal fires, read once the confirmation opens.
  const automationRead = useBridgeMutation<RunRemovalAutomationAnswer>('sync:remove:automation', {
    responseType: 'sync:remove:automation:response',
    errorType: 'sync:remove:automation:error',
    timeoutMs: RUN_REMOVAL_AUTOMATION_TIMEOUT_MS,
  });
  const { requested: cancelRequested, cancel: cancelRemoval } = useOperationCancel(
    removal.requestId,
    {
      title: t('runRemoval.sync.cancelRefused'),
      message: t('runRemoval.sync.cancelRefusedDetail'),
    },
  );
  const removingLine = useWorkFocus<HTMLParagraphElement>(
    removal.loading ? (cancelRequested ? 'stopping' : 'removing') : null,
  );

  // Read again once per answer, a refusal included: what is left, and the mark.
  const { refetch } = info;
  const answered = removal.data;
  const refused = removal.error;
  useEffect(() => {
    if (answered || refused) refetch();
  }, [answered, refused, refetch]);

  const kept = info.data?.info;
  // Told to the results of the run beside the card, and to its entry in the
  // history, which went on offering to verify what is gone.
  useNoteRunDeletion(runId, kept ? deletionOf(kept, rewound) : undefined);
  if (info.data && !kept) {
    return (
      <p className="text-[11px] text-text-secondary" data-testid="sync-removal-not-kept">
        {t('runRemoval.sync.notKept')}
      </p>
    );
  }
  if (!kept) return null;

  const targetOrg = orgs.find((o) => o.id === kept.targetOrgId);
  const org = orgDisplayName(targetOrg, kept.targetOrgId);
  // What the command line's removal is given for the target: its alias of
  // its own, which the Salesforce CLI resolves, never the user's login.
  const targetWord = targetOrg ? aliasWordOf(targetOrg) : ALIAS_PLACEHOLDER;
  const removedOn = kept.removed
    ? (formatStoredDate(kept.removed.removedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'))
    : undefined;

  /** What the run wrote over that a removal gives back now, per object. */
  const putBack = kept.putBack ?? [];
  /** What the run deleted that a removal brings back from the recycle bin now, per object. */
  const bringBack = kept.bringBack ?? [];
  // Every record the run created, offered again once an undo brought back
  // what its removal found gone; what is left otherwise.
  const again =
    backAfterRemoval(rewound, kept.removed?.removedAt) && (kept.createdByObject ?? []).length > 0;
  const undoneOn =
    again && rewound?.undoneAt !== undefined
      ? (formatStoredDate(rewound.undoneAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'))
      : undefined;
  const removing = again ? (kept.createdByObject ?? []) : kept.left;
  // A call the run stopped during that no sweep settled: the removal's sweep
  // settles it once it finds nothing of it left in its window, whatever is
  // left of the run's records. Offered only for those, a run stopped during
  // its first call, or removed once without the sweep, had no way out here,
  // and the next run of its configuration stayed refused (`earlierRunOpen`).
  const callNamed = kept.inFlight !== undefined;
  // In a production org the call is settled from the command line, whether the
  // removal is refused with its sweep or goes without it.
  const callProduction = kept.inFlight && kept.runFile !== undefined && (
    <ProductionCall
      call={kept.inFlight}
      userUntold={kept.userUntold === true}
      runFile={kept.runFile}
      targetWord={targetWord}
      org={org}
    />
  );
  /** Nothing of the run left but what the sweep's last list showed, or its last sweep could not read. */
  const sweepAlone =
    (sweepLeft > 0 || sweepUnread) &&
    !kept.sweepRefused &&
    removing.length + putBack.length + bringBack.length === 0 &&
    !callNamed;
  const offered =
    removing.length > 0 || putBack.length > 0 || bringBack.length > 0 || callNamed || sweepAlone;
  const kind = kindOf(kept);
  const words = KIND_KEYS[kind];
  const keptUntil =
    kept.putBackKeptUntil !== undefined
      ? (formatStoredDate(kept.putBackKeptUntil, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'))
      : undefined;
  let action: React.ReactNode = null;
  if (offered && kept.refusal) {
    action = (
      <div className="flex flex-col gap-0.5" data-testid="sync-removal-refused">
        <p className="text-[11px] text-text-primary">
          {t(refusalKeyOf(kept.refusal.code, kept.runningElsewhere), { org })}
        </p>
        {/* The reason Production Guard gave: the other refusals are said whole. */}
        {kept.refusal.code === 'GUARD_BLOCKED' && (
          <p className="text-[10px] text-text-secondary wrap-break-word">
            {withoutItsStatement(kept.refusal.message)}
          </p>
        )}
        {kept.refusal.code === 'GUARD_BLOCKED' && kept.left.length > 0 && (
          <RunIdsFile runFile={kept.runFile} org={org} />
        )}
        {kept.refusal.code === 'GUARD_BLOCKED' && callProduction}
      </div>
    );
  } else if (offered) {
    action = (
      <Button
        variant="secondary"
        size="sm"
        icon={<Trash2 size={11} />}
        loading={removal.loading}
        disabled={removal.loading}
        onClick={() => {
          setIncludeChanged(false);
          // Ticked for a run that stopped during a call: its sweep is what settles it.
          // For what the last list showed alone too: nothing else takes it.
          setSweep((callNamed && !kept.sweepRefused) || sweepAlone);
          setMuteAutomation(false);
          setEndedJobs([]);
          setConfirming(true);
        }}
        data-testid={again ? 'sync-removal-remove-again' : 'sync-removal-remove'}
        className="self-start text-[11px]"
      >
        {again
          ? t('runResults.rewound.removeAgain')
          : kept.removed
            ? t('runRemoval.sync.removeLeft')
            : t(words.remove)}
      </Button>
    );
  }

  const confirmRemoval = (): void => {
    removal.mutate({
      runId,
      ...(includeChanged ? { includeChanged: true } : {}),
      ...asked,
      ...(again ? { again: true } : {}),
      ...(muteAutomation ? { muteAutomation: true } : {}),
      ...(endedJobs.length > 0 ? { acceptUnreadJobs: endedJobs } : {}),
    });
    setSettledByList(null);
    setConfirming(false);
  };
  /** The confirmation again, its sweep ticked by this gesture and its list read. */
  const askSweep = (): void => {
    setIncludeChanged(false);
    setSweep(true);
    setMuteAutomation(false);
    setEndedJobs([]);
    setConfirming(true);
  };
  /** The confirmation again, the jobs its last removal waited for said to have ended. */
  const askOnceEnded = (jobs: string[]): void => {
    setIncludeChanged(false);
    setSweep(false);
    setMuteAutomation(false);
    setEndedJobs(jobs);
    setConfirming(true);
  };
  // Its call settled by the list above, nothing of the run left to take back
  // and nothing of the automation's found: confirmed all the same, the
  // removal was refused as done already to a person who did as told. A list
  // that could not read all it looks for lets the removal's sweep read again.
  const nothingLeft =
    settledByList?.nothingLeft === true &&
    removing.length === 0 &&
    putBack.length === 0 &&
    bringBack.length === 0;
  const acts: RemovalAct[] = [
    ...(removing.length > 0 ? (['deletes'] as const) : []),
    ...(putBack.length > 0 ? (['givesBack'] as const) : []),
    ...(bringBack.length > 0 ? (['bringsBack'] as const) : []),
  ];
  /** Of a removal that counts nothing: what the call it settles left, or the run's records untold. */
  const nothingCounted =
    callNamed && !kept.sweepRefused
      ? 'runRemoval.question.callAlone'
      : 'runRemoval.question.deletesUncounted';
  /** Closed: a call its list settled is no longer named by the card. */
  const closeConfirmation = (): void => {
    setConfirming(false);
    if (!settledByList) return;
    setSettledByList(null);
    refetch();
  };
  const result = removal.data?.result;
  const titleKey = result && syncRemovalTitleKey(result, (kept.jobs ?? []).length);

  return (
    <section
      className="flex flex-col gap-2 rounded-sm border border-subtle bg-surface-1 p-2"
      data-testid={testId ?? 'sync-removal'}
      aria-label={t(words.title)}
    >
      <h5 className="text-xs font-semibold text-text-primary">{t(words.title)}</h5>
      {/* Of a run whose file names nothing it created but a call or a Bulk API
          job, "0 created" read false: either may have created rows no file names. */}
      {kind === 'created' &&
        (kept.created > 0 || (!callNamed && (kept.jobs ?? []).length === 0)) && (
          <p className="text-[11px] text-text-secondary" data-testid="sync-removal-created">
            {t('runRemoval.sync.created', {
              count: kept.created,
              formatted: formatNumber(kept.created),
              org,
            })}
          </p>
        )}
      {(kept.overwritten ?? 0) > 0 && (
        <p className="text-[11px] text-text-secondary" data-testid="sync-removal-overwritten">
          {t(
            putBack.length > 0 || (kept.putBackNotKept ?? 0) === 0
              ? 'runRemoval.sync.overwritten'
              : 'runRemoval.sync.overwrittenNotKept',
            {
              count: kept.overwritten ?? 0,
              formatted: formatNumber(kept.overwritten ?? 0),
              org,
            },
          )}
          {keptUntil !== undefined && ` · ${t('runRemoval.sync.keptUntil', { date: keptUntil })}`}
        </p>
      )}
      {(kept.putBackNotKept ?? 0) > 0 && (
        <p className="text-[11px] text-text-primary" data-testid="sync-removal-put-back-not-kept">
          {t('runRemoval.sync.putBackNotKept', { n: formatNumber(kept.putBackNotKept ?? 0) })}
        </p>
      )}
      {(kept.deleted ?? 0) > 0 && (
        <p className="text-[11px] text-text-secondary" data-testid="sync-removal-deleted">
          {t('runRemoval.sync.deleted', {
            count: kept.deleted ?? 0,
            formatted: formatNumber(kept.deleted ?? 0),
            org,
          })}
        </p>
      )}
      {(kept.deletedMadeAgain ?? 0) > 0 && (
        <p className="text-[11px] text-text-primary" data-testid="sync-removal-deleted-made-again">
          {t('runRemoval.sync.deletedMadeAgain', {
            count: kept.deletedMadeAgain ?? 0,
            formatted: formatNumber(kept.deletedMadeAgain ?? 0),
          })}
        </p>
      )}
      {(kept.deletedNotComingBack ?? 0) > 0 && (
        <p
          className="text-[11px] text-text-primary"
          data-testid="sync-removal-deleted-not-coming-back"
        >
          {t('runRemoval.sync.deletedNotComingBack', {
            count: kept.deletedNotComingBack ?? 0,
            formatted: formatNumber(kept.deletedNotComingBack ?? 0),
          })}
        </p>
      )}
      {kept.notKeptEncrypted && kept.notKeptEncrypted.length > 0 && (
        <p className="text-[11px] text-text-primary" data-testid="sync-removal-not-kept-encrypted">
          {kept.encryptedUnread === undefined
            ? t('runRemoval.sync.notKeptEncrypted', { fields: kept.notKeptEncrypted.join(', ') })
            : t('runRemoval.sync.notKeptEncryptedUnread', {
                fields: kept.notKeptEncrypted.join(', '),
                reason: kept.encryptedUnread,
              })}
        </p>
      )}
      {kept.writtenAgain && offered && (
        <SyncWrittenAgain writtenAgain={kept.writtenAgain} testId="sync-removal-written-again" />
      )}
      {/* A Bulk API job no line answers is no sweep's to settle: read back by
          its id as the run is listed, or accepted from the command line once
          the org can no longer be asked about it. One still running is waited
          for: the command line refuses to settle it. */}
      <RunJobsLeft
        jobs={kept.jobs ?? []}
        runFile={kept.runFile}
        targetWord={targetWord}
        org={org}
        module="sync"
      />
      {kept.removed && removedOn !== undefined && (
        <ForgeRunRemovalMark mark={kept.removed} date={removedOn} />
      )}
      {undoneOn !== undefined && (
        <p className="text-[11px] text-text-primary" data-testid="sync-removal-back">
          {t('runResults.rewound.undoneAfterRemoval', { date: undoneOn })}
        </p>
      )}
      {sweepAlone && sweepLeft > 0 && !kept.refusal && (
        <p className="text-[11px] text-status-warning" data-testid="sync-removal-sweep-left">
          {t('runRemoval.sweep.left', {
            count: sweepLeft,
            formatted: formatNumber(sweepLeft),
            org,
          })}
        </p>
      )}
      {action}
      {kept.sweepRefused && callProduction}
      {removal.loading && (
        <div className="flex flex-wrap items-center gap-2">
          <p
            ref={removingLine}
            role="status"
            tabIndex={-1}
            className="text-[11px] text-text-secondary focus:outline-hidden"
            data-testid="sync-removal-removing"
          >
            {cancelRequested ? t('runRemoval.sync.stopping') : t('runRemoval.sync.removing')}
          </p>
          {removal.requestId && (
            <Button
              variant="danger"
              size="sm"
              icon={<Square size={11} />}
              disabled={cancelRequested}
              focusableWhenDisabled
              onClick={cancelRemoval}
              data-testid="sync-removal-cancel"
              className="text-[11px]"
            >
              {t('runRemoval.sync.cancel')}
            </Button>
          )}
        </div>
      )}
      {removal.error && (
        <ErrorBanner
          {...removalErrorShown(
            t,
            { ...removal, error: removal.error },
            {
              org,
              callUnswept: SYNC_CALL_KEYS.unswept,
              elsewhere: kept.runningElsewhere === true,
            },
          )}
          data-testid="sync-removal-error"
        />
      )}
      {result?.inFlightCall && (
        <RemovalCallSaid
          call={result.inFlightCall}
          targetWord={targetWord}
          org={org}
          module="sync"
          keys={SYNC_CALL_KEYS}
        />
      )}
      {result && (
        <>
          {(result.objects.length > 0 ||
            result.sweep ||
            (!result.restored && !result.undeleted)) && (
            <ForgeRunRemovalResult
              result={result}
              org={org}
              {...(titleKey ? { titleKey } : {})}
              {...(offered && !kept.refusal && !kept.sweepRefused
                ? { onTakeBackMade: askSweep }
                : {})}
            />
          )}
          {result.undeleted && (
            <UndeletedResult
              undeleted={result.undeleted}
              org={org}
              words={UNDELETED_WORDS}
              testId="sync-removal-undeleted"
            />
          )}
          {result.restored && (
            <RestoredResult
              restored={result.restored}
              org={org}
              words={RESTORED_WORDS}
              userNames={result.userNames}
              testId="sync-removal-restored"
            />
          )}
          {offered && !kept.refusal && (
            <UnreadJobsEnded
              jobs={jobsWaitedFor(result)}
              orgName={org}
              act="removal"
              onEnded={askOnceEnded}
            />
          )}
          {result.readWhole && result.readWhole.length > 0 && (
            <p className="text-[11px] text-text-secondary" data-testid="sync-removal-read-whole">
              {t('runRemoval.sync.readWhole', {
                config: kept.configName,
                objects: result.readWhole.join(', '),
              })}
            </p>
          )}
          {(result.filesForgotten ?? 0) > 0 && (
            <p
              className="text-[11px] text-text-secondary"
              data-testid="sync-removal-files-forgotten"
            >
              {t('runRemoval.sync.filesForgotten', {
                count: result.filesForgotten ?? 0,
                formatted: formatNumber(result.filesForgotten ?? 0),
                config: kept.configName,
              })}
            </p>
          )}
          <ActNotesPart notices={result.notices} testId="sync-removal-notes" />
        </>
      )}
      <DangerConfirm
        open={confirming}
        onClose={closeConfirmation}
        {...(nothingLeft ? { held: t('runRemoval.sync.nothingLeftToConfirm') } : {})}
        onConfirm={confirmRemoval}
        title={t(sweepAlone ? 'runRemoval.question.sweepAloneTitle' : words.removeTitle, { org })}
        // What goes, or comes back, by object, then what stays: the rules
        // behind the two are one click away, under Details. None of the run's
        // records left, it is what the sweep below lists that goes.
        description={
          sweepAlone
            ? t('runRemoval.question.sweepAlone', { org })
            : kind === 'deleted'
              ? t('runRemoval.sync.removeDescriptionDeleted', { org })
              : t(acts[0] ? ACT_WORDS[acts[0]] : nothingCounted, { org })
        }
        details={
          sweepAlone
            ? [t('runRemoval.question.sweepAloneDescription', { org })]
            : detailsOf(t, kept, kind, bringBack.length > 0, org)
        }
        confirmText={org}
        confirmLabel={confirmLabelOf(t, removing, putBack, bringBack, sweep)}
      >
        {removing.length > 0 && (
          <ForgeRunRemovalPlan
            plan={removing}
            linked={0}
            {...(removedOn !== undefined && !again ? { leftBy: removedOn } : {})}
          />
        )}
        {putBack.length > 0 && (
          <div className="mt-1.5 flex flex-col gap-0.5 first:mt-0">
            {acts[0] !== 'givesBack' && <p>{t(ACT_WORDS.givesBack, { org })}</p>}
            <ul className="flex flex-col gap-0.5" data-testid="sync-removal-put-back">
              {putBack.map((object) => (
                <li
                  key={object.objectApiName}
                  data-testid={`sync-removal-put-back-${object.objectApiName}`}
                  className="font-mono"
                >
                  {t('runRemoval.sync.putBack', {
                    count: object.count,
                    formatted: formatNumber(object.count),
                    object: object.objectApiName,
                  })}
                </li>
              ))}
            </ul>
          </div>
        )}
        {bringBack.length > 0 && (
          <div className="mt-1.5 flex flex-col gap-0.5 first:mt-0">
            {/* Said by the description of a run that only deleted. */}
            {kind !== 'deleted' && acts[0] !== 'bringsBack' && (
              <p data-testid="sync-removal-bring-back-note">{t(ACT_WORDS.bringsBack, { org })}</p>
            )}
            <ul className="flex flex-col gap-0.5" data-testid="sync-removal-bring-back">
              {bringBack.flatMap(
                ({ objectApiName: object, count, notComingBack = 0, madeAgain = 0, along }) => [
                  count > 0 && (
                    <li
                      key={object}
                      data-testid={`sync-removal-bring-back-${object}`}
                      className="font-mono"
                    >
                      {t('runRemoval.sync.bringBack', {
                        count,
                        formatted: formatNumber(count),
                        object,
                      })}
                    </li>
                  ),
                  along && (
                    <li
                      key={`${object}-along`}
                      data-testid={`sync-removal-bring-along-${object}`}
                      className="font-mono"
                    >
                      {t('runRemoval.sync.bringAlong', {
                        object,
                        org,
                        along: along
                          .map(
                            (went) =>
                              `${withColon(went.objectApiName)} ${formatNumber(went.records)}`,
                          )
                          .join(', '),
                      })}
                    </li>
                  ),
                  madeAgain > 0 && (
                    <li
                      key={`${object}-again`}
                      data-testid={`sync-removal-to-make-again-${object}`}
                      className="font-mono"
                    >
                      {t('runRemoval.sync.toMakeAgain', {
                        count: madeAgain,
                        formatted: formatNumber(madeAgain),
                        object,
                      })}
                    </li>
                  ),
                  notComingBack > 0 && (
                    <li
                      key={`${object}-lost`}
                      data-testid={`sync-removal-not-coming-back-${object}`}
                      className="font-mono"
                    >
                      {t('runRemoval.sync.notComingBack', {
                        count: notComingBack,
                        formatted: formatNumber(notComingBack),
                        object,
                      })}
                    </li>
                  ),
                ],
              )}
            </ul>
          </div>
        )}
        {kind !== 'deleted' && (
          <p className="mt-1.5" data-testid="sync-removal-stays">
            {staysOf(t, kept, acts, sweep, org)}
          </p>
        )}
        {(kept.putBackNotKept ?? 0) > 0 && (
          <p data-testid="sync-removal-confirm-not-kept">
            {t('runRemoval.sync.putBackNotKept', { n: formatNumber(kept.putBackNotKept ?? 0) })}
          </p>
        )}
        {kept.writtenAgain && (
          <SyncWrittenAgain
            writtenAgain={kept.writtenAgain}
            testId="sync-removal-confirm-written-again"
          />
        )}
        {undoneOn !== undefined && (
          <p className="mt-1.5" data-testid="sync-removal-again-note">
            {t('runRemoval.removeAgainNote', { date: undoneOn })}
          </p>
        )}
        {confirming && putBack.length + bringBack.length > 0 && (
          <SyncMaskingsAhead runId={runId} includeChanged={includeChanged} org={org} />
        )}
        <RunRemovalAutomation
          read={automationRead}
          runId={runId}
          org={org}
          targetOrgId={kept.targetOrgId}
          again={again}
          sweptObjects={sweep && sweepListing ? sweepTakenObjects(sweepListing, ticks) : []}
          mute={{ checked: muteAutomation, onChange: setMuteAutomation }}
          testId="sync-removal-automation"
          muteTestId="sync-removal-automation-mute"
        />
        <label className="flex items-center gap-2 mt-2 cursor-pointer">
          <input
            type="checkbox"
            checked={includeChanged}
            onChange={(e) => setIncludeChanged(e.target.checked)}
            data-testid="sync-removal-include-changed"
          />
          {t('runRemoval.sync.includeChanged')}
        </label>
        {/* Never ticked unasked but for a call to settle: a sweep deletes records the run did not write.
            Not offered where Production Guard refuses it. */}
        {!kept.sweepRefused && (
          <label className="flex items-center gap-2 mt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={sweep}
              onChange={(e) => setSweep(e.target.checked)}
              data-testid="sync-removal-sweep-toggle"
            />
            {t('runRemoval.removeSweep')}
          </label>
        )}
        {sweep && confirming && (
          <SyncRemovalSweep
            runId={runId}
            org={org}
            targetWord={targetWord}
            ticks={ticks}
            onTicksChange={setTicks}
            onListing={takeListing}
          />
        )}
      </DangerConfirm>
    </section>
  );
};

/**
 * What the removal would do to the maskings left stopped on the target, and
 * how many records come back in clear behind them: read as its confirmation
 * opens, and again as the changed records are included or not.
 */
const SyncMaskingsAhead: React.FC<{ runId: string; includeChanged: boolean; org: string }> = ({
  runId,
  includeChanged,
  org,
}) => {
  const read = useBridgeQuery<SyncRemoveMaskingsResponse['payload']>(
    'sync:remove:maskings',
    { runId, includeChanged },
    {
      errorType: 'sync:remove:maskings:error',
      timeoutMs: MASKINGS_AHEAD_TIMEOUT_MS,
      dropOnChange: true,
    },
  );
  return <MaskingsAheadNote read={read} org={org} testId="sync-removal-maskings" />;
};

/**
 * A path as a shell reads it back whole, quoted as every line the panel hands
 * to a terminal is (`commandLineOf`): its quotes and its backslashes escaped.
 */
function quotedPath(path: string): string {
  return commandLineOf([path]);
}
