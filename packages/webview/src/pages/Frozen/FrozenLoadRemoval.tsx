import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Eraser, Square, Trash2 } from 'lucide-react';
import type {
  ForgeRemovalSteps,
  ForgeSweepListing,
  ForgeTargetAutomation,
  FrozenLoadRecordsInfo,
  FrozenLoadReportInfo,
  FrozenReloadSweep as FrozenReloadSwept,
  FrozenReloadSweepListing,
  FrozenRemovalResult,
  FrozenRemoveSweepResponse,
  FrozenReplayRef,
} from '@sandforge/shared';
import {
  firedOnRemovalStepsOf,
  mutePlanOf,
  removalStepsBypassesOf,
  removalStepsWrites,
  sweepTakenObjects,
  orgDisplayName,
  aliasWordOf,
  ALIAS_PLACEHOLDER,
} from '@sandforge/shared';
import type { FrozenLoadCallInfo, FrozenLoadCallResult } from '@sandforge/shared';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { useOrgStore } from '../../stores/useOrgStore';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { Card, CardBody } from '../../components/ui/Card';
import { CallStaysReason } from '../../components/ui/CallStaysReason';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { AutomationMuteBox } from '../../components/ui/AutomationMuteBox';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RewoundMark } from '../../components/ui/RewoundMark';
import { useRewoundMarks } from '../../hooks/useRewoundMarks';
import { muteOffered, muteRefusedForRight } from '../../utils/muteOffer';
import {
  ForgeRunRemovalMark,
  ForgeRunRemovalPlan,
  ForgeRunRemovalResult,
  removalConfirmLabel,
  tookAllItsRecords,
} from '../Forge/ForgeRunRemovalView';
import { useOperationCancel } from '../../hooks/useOperationCancel';
import { useWorkFocus } from '../../hooks/useOutcomeFocus';
import {
  ForgeRunSweepResult,
  ForgeSweepListingView,
  useRemovalSweep,
  type SweepTicks,
} from '../Forge/ForgeRemovalSweep';
import {
  DELETE_WHEN_KEYS,
  RemovalAutomationView,
  type RemovalAutomationShown,
  type RemovalAutomationWords,
} from '../Forge/ForgeRemovalAutomation';
import { removalRefusalWords } from '../Forge/removalRefusalWords';
import { FrozenReloadRefused } from './FrozenReloadRefused';
import { frozenErrorWords, type FrozenRun } from './frozenErrorWords';

/**
 * How long a removal may keep the page waiting: Production Guard may wait on
 * a person, and a load can hold as many records as the dataset's budget.
 */
const REMOVAL_TIMEOUT_MS = 1_800_000;

/** How long the read of what a sweep would take may take: the target's automation, then one read per object. */
const SWEEP_READ_TIMEOUT_MS = 150_000;

/** How long the read of what the removal fires may take: the extension gives up after 60 seconds. */
const AUTOMATION_READ_TIMEOUT_MS = 90_000;

/** What `frozen:remove` answers. */
interface RemoveAnswer {
  result: FrozenRemovalResult;
  operationId: string;
}

/** What `frozen:remove:sweep` answers: the load's sweep, and each other load's it sweeps with it. */
type SweepAnswer = Exclude<FrozenRemoveSweepResponse['payload'], { reload: true }>;

/** What `frozen:remove:automation` answers. */
interface AutomationAnswer {
  loadedAt: string;
  automation: ForgeTargetAutomation;
  steps: ForgeRemovalSteps;
}

/** What the confirmation's automation section says, as a removal takes a load or a replay back. */
const AUTOMATION_WORDS: Readonly<Record<FrozenRun, RemovalAutomationWords>> = {
  load: {
    title: 'frozen.removal.automationTitle',
    loading: 'frozen.removal.automationLoading',
    intro: 'frozen.removal.automationIntro',
    none: 'frozen.removal.automationNone',
    error: 'frozen.removal.automationError',
  },
  replay: {
    title: 'frozen.replay.removal.automationTitle',
    loading: 'frozen.replay.removal.automationLoading',
    intro: 'frozen.replay.removal.automationIntro',
    none: 'frozen.replay.removal.automationNone',
    error: 'frozen.replay.removal.automationError',
  },
};

/** The sentences of the card and its confirmation that name the run; the others name none. */
interface RemovalRunWords {
  title: string;
  titleEarlier: string;
  loadedInto: string;
  earlierNote: string;
  remove: string;
  removeLeft: string;
  removeTitle: string;
  removeDescription: string;
  changedRule: string;
  includeChanged: string;
  sweep: string;
  sweepAloneTitle: string;
  sweepAloneDescription: string;
  sweepLoading: string;
  removing: string;
  orgGone: string;
  nothingCreated: string;
  keptByThePlatform: string;
  callStopped: string;
  callBroke: string;
  /** Its removal took every record it names, and leaves a call or a job of it open. */
  leftOpen: string;
}

/** {@link RemovalRunWords}, by what the run is to the person: a load of a dataset, or a replay. */
const RUN_WORDS: Readonly<Record<FrozenRun, RemovalRunWords>> = {
  load: {
    title: 'frozen.removal.title',
    titleEarlier: 'frozen.removal.titleEarlier',
    loadedInto: 'frozen.removal.loadedInto',
    earlierNote: 'frozen.removal.earlierNote',
    remove: 'frozen.removal.remove',
    removeLeft: 'frozen.removal.removeLeft',
    removeTitle: 'frozen.removal.removeTitle',
    removeDescription: 'frozen.removal.removeDescription',
    changedRule: 'frozen.removal.changedRule',
    includeChanged: 'frozen.removal.includeChanged',
    sweep: 'frozen.removal.sweep',
    sweepAloneTitle: 'frozen.removal.sweepAloneTitle',
    sweepAloneDescription: 'frozen.removal.sweepAloneDescription',
    sweepLoading: 'frozen.removal.sweepLoading',
    removing: 'frozen.removal.removing',
    orgGone: 'frozen.removal.orgGone',
    nothingCreated: 'frozen.removal.nothingCreated',
    keptByThePlatform: 'frozen.removal.keptByThePlatform',
    callStopped: 'frozen.removal.callStopped',
    callBroke: 'frozen.removal.callBroke',
    leftOpen: 'runRemoval.load.resultLeftOpen',
  },
  replay: {
    title: 'frozen.replay.removal.title',
    titleEarlier: 'frozen.replay.removal.titleEarlier',
    loadedInto: 'frozen.replay.removal.replayedInto',
    earlierNote: 'frozen.replay.removal.earlierNote',
    remove: 'frozen.replay.removal.remove',
    removeLeft: 'frozen.replay.removal.removeLeft',
    removeTitle: 'frozen.replay.removal.removeTitle',
    removeDescription: 'frozen.replay.removal.removeDescription',
    changedRule: 'frozen.replay.removal.changedRule',
    includeChanged: 'frozen.replay.removal.includeChanged',
    sweep: 'frozen.replay.removal.sweep',
    sweepAloneTitle: 'frozen.replay.removal.sweepAloneTitle',
    sweepAloneDescription: 'frozen.replay.removal.sweepAloneDescription',
    sweepLoading: 'frozen.replay.removal.sweepLoading',
    removing: 'frozen.replay.removal.removing',
    orgGone: 'frozen.replay.removal.orgGone',
    nothingCreated: 'frozen.replay.removal.nothingCreated',
    keptByThePlatform: 'frozen.replay.removal.keptByThePlatform',
    callStopped: 'frozen.replay.removal.callStopped',
    callBroke: 'frozen.replay.removal.callBroke',
    leftOpen: 'runRemoval.replay.resultLeftOpen',
  },
};

/**
 * A replay named as one string, so that a request read again for it is not
 * read again for a new object of the same replay; empty for a load.
 */
function replayKeyOf(replay: FrozenReplayRef | undefined): string {
  return replay ? `${replay.organizationId}/${replay.checkpointId}` : '';
}

/** What a request of a removal names beside the load: the replay of {@link replayKeyOf}, if any. */
function replayOfKey(key: string): { replay?: FrozenReplayRef } {
  if (key === '') return {};
  const [organizationId = '', checkpointId = ''] = key.split('/');
  return { replay: { organizationId, checkpointId } };
}

/**
 * Whether a removal is partial for a call or a Bulk API job of its load alone,
 * named above its result: every record the load names went, and each sweep
 * took what it was asked to. "The others stay, as listed" was said with none
 * listed.
 */
function leftOpenAlone(result: FrozenRemovalResult): boolean {
  const sweeps = [result.sweep, ...(result.otherLoadSweeps ?? []).map((swept) => swept.result)];
  return (
    result.status === 'partial' &&
    tookAllItsRecords(result.objects) &&
    sweeps.every((sweep) => sweep === undefined || sweep.status === 'success')
  );
}

/** Props for {@link FrozenRemovalAutomation}. */
interface FrozenRemovalAutomationProps {
  /** The org the load wrote to, registered. */
  orgId: string;
  /** When the load wrote its last record: which load. */
  loadedAt: string;
  /** The org as the user knows it. */
  org: string;
  /** The objects a sweep ticked with the removal deletes records of. */
  sweptObjects: readonly string[];
  /** Read for a reload's purge, which takes what every load before it left. */
  reload?: boolean;
  mute: { checked: boolean; onChange: (checked: boolean) => void };
  /**
   * Told what the read shown covers — the objects it read what fires on —,
   * `'failed'` once the read failed, which the section says, and undefined
   * while none answered: what the removal's confirmation waits for.
   */
  onRead?: (covered: readonly string[] | 'failed' | undefined) => void;
  /** A replay's load, read from the mapping of its checkpoint's replays, and said as a replay. */
  replay?: FrozenReplayRef;
}

/**
 * What the target runs as the removal takes the load back, read as the
 * confirmation opens and listed before the user types the org's name: what
 * fires as it sets an activated order back to Draft, then before and after
 * each delete, what a sweep ticked with it deletes among them, read again as
 * the ticks change it. A removal of a load fired the target's flows with no
 * question and no way to keep them quiet. Where a bypass silences something of
 * it, the box that mutes it for the removal is offered under it, planned from
 * the same steps; the read shown stays until the answer lands. A reload's
 * confirmation shows it too: its purge deletes as a removal does.
 */
export const FrozenRemovalAutomation: React.FC<FrozenRemovalAutomationProps> = ({
  orgId,
  loadedAt,
  org,
  sweptObjects,
  reload = false,
  mute,
  onRead,
  replay,
}) => {
  const read = useBridgeMutation<AutomationAnswer>('frozen:remove:automation', {
    responseType: 'frozen:remove:automation:response',
    errorType: 'frozen:remove:automation:error',
    timeoutMs: AUTOMATION_READ_TIMEOUT_MS,
  });
  const { mutate } = read;
  // A new request clears the answer it waits on: the last one is shown
  // meanwhile.
  const [lastRead, setLastRead] = useState<AutomationAnswer | null>(null);
  // By value: a new list of the same objects reads nothing again.
  const swept = sweptObjects.join(',');
  const replayKey = replayKeyOf(replay);
  const readAgain = useCallback(
    () =>
      mutate({
        targetOrgId: orgId,
        loadedAt,
        ...(swept !== '' ? { sweptObjects: swept.split(',') } : {}),
        ...(reload ? { reload: true } : {}),
        ...replayOfKey(replayKey),
      }),
    [orgId, loadedAt, swept, reload, replayKey, mutate],
  );
  useEffect(() => {
    setLastRead(null);
  }, [orgId, loadedAt]);
  useEffect(() => {
    readAgain();
  }, [readAgain]);
  useEffect(() => {
    if (read.data) setLastRead(read.data);
  }, [read.data]);
  const answer = read.data ?? lastRead;
  const shown: RemovalAutomationShown | undefined =
    answer && answer.loadedAt === loadedAt
      ? {
          automation: answer.automation,
          entries: firedOnRemovalStepsOf(answer.automation, answer.steps).map((fired) => ({
            part: fired.step,
            fired,
            whyKey:
              fired.step === 'delete'
                ? DELETE_WHEN_KEYS[fired.when]
                : 'orgAutomation.removal.drafted',
          })),
          bypasses: removalStepsBypassesOf(answer.automation, answer.steps),
        }
      : undefined;
  const planned =
    shown && answer ? mutePlanOf(answer.automation, removalStepsWrites(answer.steps)) : null;
  // A reload's box is the one beside Load, whose mute the load plans as it
  // starts, from its inserts and its purge: offered whatever this read of the
  // purge finds. Offered nothing while the read was on its way, it unticked
  // the box beside Load, and the reload ran unmuted. Not to a user the read
  // found unable to assign the sets: the load's mute is refused them too.
  const offer =
    reload && !muteOffered(planned) && !muteRefusedForRight(planned) ? 'atStart' : planned;
  // By value: what the read shown covers, told up as it changes. A failed
  // read is said by the section, and covers nothing.
  const covered = read.error
    ? null
    : shown && answer
      ? [...(answer.steps.setToDraft ?? []), ...(answer.steps.delete ?? [])].join(',')
      : undefined;
  useEffect(() => {
    onRead?.(covered === null ? 'failed' : covered?.split(','));
  }, [covered, onRead]);
  useEffect(() => () => onRead?.(undefined), [onRead]);
  return (
    <RemovalAutomationView
      testId="frozen-removal-automation"
      org={org}
      targetOrgId={orgId}
      words={AUTOMATION_WORDS[replay ? 'replay' : 'load']}
      shown={shown}
      error={read.error}
      reading={read.loading}
      onReadAgain={readAgain}
      after={
        <AutomationMuteBox
          offer={offer}
          orgId={orgId}
          checked={mute.checked}
          onChange={mute.onChange}
          org={org}
          testId="frozen-removal-automation-mute"
        />
      }
    />
  );
};

/**
 * Why what a sweep of a load would take could not be listed, in the page's
 * language, or nothing for what is not SandForge's to say.
 */
function sweepErrorWords(
  t: TFunction,
  read: { errorCode: string | null; errorPayload?: Record<string, unknown> | null },
  org: string,
  run: FrozenRun,
): string | undefined {
  const code = read.errorCode ?? undefined;
  return frozenErrorWords({ ...read.errorPayload, code }, t, () => org, run);
}

/** Props for {@link FrozenRemovalSweep}. */
interface FrozenRemovalSweepProps {
  /** The org the load wrote to, registered. */
  orgId: string;
  /** When the load wrote its last record: which load. */
  loadedAt: string;
  /** The org as the user knows it. */
  org: string;
  /** The ticks under the list: what it keeps, taken too. */
  ticks: SweepTicks;
  onTicksChange: (ticks: SweepTicks) => void;
  /**
   * Told what it read — the load's list, then each other load's —, `'failed'`
   * once its read failed, null until it has: what the confirmation reads the
   * automation of, and waits for.
   */
  onListings: (listings: readonly ForgeSweepListing[] | 'failed' | null) => void;
  /** A replay's load, read from the mapping of its checkpoint's replays, and said as a replay. */
  replay?: FrozenReplayRef;
}

/**
 * What a sweep asked with the removal would take, read as the confirmation's
 * sweep is ticked and listed before the user types the org's name: what the
 * target's automation made for the load, as its user, that the load's mapping
 * does not hold, what it keeps and the ticks that take that too — Forge's
 * sweep, listed as Forge lists it. Read only; the sweep reads again as the
 * removal begins, and takes what it can before the load's records go. Each
 * other load it sweeps with this one — one a reload replaced, kept for what
 * its sweep left — is listed below it, by the date of its load: run for real,
 * what the reloads' sweeps left was reached by no removal.
 */
const FrozenRemovalSweep: React.FC<FrozenRemovalSweepProps> = ({
  orgId,
  loadedAt,
  org,
  ticks,
  onTicksChange,
  onListings,
  replay,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const read = useBridgeMutation<SweepAnswer>('frozen:remove:sweep', {
    responseType: 'frozen:remove:sweep:response',
    errorType: 'frozen:remove:sweep:error',
    timeoutMs: SWEEP_READ_TIMEOUT_MS,
  });
  const { mutate } = read;
  const replayKey = replayKeyOf(replay);
  useEffect(() => {
    mutate({ targetOrgId: orgId, loadedAt, ...replayOfKey(replayKey) });
  }, [orgId, loadedAt, replayKey, mutate]);
  const answer = read.data?.loadedAt === loadedAt ? read.data : null;
  const listing = answer?.listing ?? null;
  const otherLoads = answer?.otherLoads;
  const failed = read.error !== null;
  useEffect(() => {
    onListings(
      failed ? 'failed' : listing && [listing, ...(otherLoads ?? []).map((other) => other.listing)],
    );
  }, [listing, otherLoads, failed, onListings]);
  useEffect(() => () => onListings(null), [onListings]);

  let body: React.ReactNode;
  if (read.error) {
    body = (
      <p data-testid="frozen-sweep-error" className="text-status-warning">
        {t('frozen.removal.sweepError', {
          org,
          reason: sweepErrorWords(t, read, org, replay ? 'replay' : 'load') ?? read.error,
        })}
      </p>
    );
  } else if (!listing) {
    body = (
      <p data-testid="frozen-sweep-loading" className="text-text-secondary">
        {t(RUN_WORDS[replay ? 'replay' : 'load'].sweepLoading, { org })}
      </p>
    );
  } else {
    body = (
      <>
        <ForgeSweepListingView listing={listing} ticks={ticks} onTicksChange={onTicksChange} />
        {(otherLoads ?? []).map((other) => (
          <div
            key={other.loadedAt}
            className="flex flex-col gap-1"
            data-testid="frozen-removal-sweep-other-load"
          >
            <p className="font-medium">
              {t('frozen.load.reloadConfirm.sweepOf', {
                date:
                  formatStoredDate(other.loadedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
              })}
            </p>
            <ForgeSweepListingView
              listing={other.listing}
              ticks={ticks}
              onTicksChange={onTicksChange}
            />
          </div>
        ))}
      </>
    );
  }
  return (
    <section
      aria-labelledby={headingId}
      data-testid="frozen-removal-sweep"
      className="mt-2 flex flex-col gap-1 text-[11px] text-text-primary"
    >
      <h4 id={headingId} className="text-[11px] font-semibold">
        {t('frozen.removal.sweepTitle', { org })}
      </h4>
      {body}
    </section>
  );
};

/** What `frozen:remove:sweep` answers for a reload: the sweep of each load it replaces. */
type ReloadSweepAnswer = Extract<FrozenRemoveSweepResponse['payload'], { reload: true }>;

/** Props for {@link FrozenReloadSweep}. */
interface FrozenReloadSweepProps {
  /** The org the loads wrote to, registered. */
  orgId: string;
  /** When the last load wrote its last record: the load the card shows. */
  loadedAt: string;
  /** The org as the user knows it. */
  org: string;
  /** The ticks under the lists, one pair for all: what they keep, taken too. */
  ticks: SweepTicks;
  onTicksChange: (ticks: SweepTicks) => void;
  /**
   * Told what it read, `'failed'` once its read failed, null until it has:
   * what the reload's confirmation reads the automation of, and waits for.
   */
  onListings: (listings: readonly FrozenReloadSweepListing[] | 'failed' | null) => void;
}

/**
 * What a sweep asked with a reload would take, per load the reload replaces,
 * read as its confirmation's sweep is ticked and listed before the user types
 * the org's name, as a removal's sweep is: what the target's automation made
 * for each load, as its user, that its mapping does not hold. The purge took
 * the loads' records and left that: on a real org, the tasks a flow opens on
 * each contact went from 30 to 60 to 90 over two reloads. Read only; the
 * sweep reads again as the reload begins.
 */
export const FrozenReloadSweep: React.FC<FrozenReloadSweepProps> = ({
  orgId,
  loadedAt,
  org,
  ticks,
  onTicksChange,
  onListings,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const read = useBridgeMutation<ReloadSweepAnswer>('frozen:remove:sweep', {
    responseType: 'frozen:remove:sweep:response',
    errorType: 'frozen:remove:sweep:error',
    timeoutMs: SWEEP_READ_TIMEOUT_MS,
  });
  const { mutate } = read;
  useEffect(() => {
    mutate({ targetOrgId: orgId, loadedAt, reload: true });
  }, [orgId, loadedAt, mutate]);
  const loads = read.data?.loadedAt === loadedAt ? read.data.loads : null;
  const failed = read.error !== null;
  useEffect(() => {
    onListings(failed ? 'failed' : loads);
  }, [loads, failed, onListings]);
  useEffect(() => () => onListings(null), [onListings]);

  let body: React.ReactNode;
  if (read.error) {
    body = (
      <p data-testid="frozen-reload-sweep-error" className="text-status-warning">
        {t('frozen.removal.sweepError', {
          org,
          reason:
            read.errorCode === 'LOAD_CHANGED'
              ? t('frozen.load.reloadConfirm.loadChanged')
              : (sweepErrorWords(t, read, org, 'load') ?? read.error),
        })}
      </p>
    );
  } else if (!loads) {
    body = (
      <p data-testid="frozen-reload-sweep-loading" className="text-text-secondary">
        {t('frozen.removal.sweepLoading', { org })}
      </p>
    );
  } else {
    body = loads.map((load) => (
      <div
        key={load.loadedAt}
        className="flex flex-col gap-1"
        data-testid="frozen-reload-sweep-load"
      >
        <p className="font-medium">
          {t('frozen.load.reloadConfirm.sweepOf', {
            date: formatStoredDate(load.loadedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
          })}
        </p>
        <ForgeSweepListingView listing={load.listing} ticks={ticks} onTicksChange={onTicksChange} />
      </div>
    ));
  }
  return (
    <section
      aria-labelledby={headingId}
      data-testid="frozen-reload-sweep"
      className="mt-2 flex flex-col gap-1 text-[11px] text-text-primary"
    >
      <h4 id={headingId} className="text-[11px] font-semibold">
        {t('frozen.removal.sweepTitle', { org })}
      </h4>
      {body}
    </section>
  );
};

/** Props for {@link ReloadSweeps}. */
interface ReloadSweepsProps {
  sweeps: readonly FrozenReloadSwept[];
  /** The org they swept, as the user knows it. */
  org: string;
  testId: string;
}

/**
 * What the sweep asked with a reload took and left for each load it
 * replaced, as a removal's result says it: in the load's report, and beside
 * the error of a reload that stopped or failed once its sweep had deleted;
 * and what a removal's sweep took and left for each other load it swept with
 * the one it removed.
 */
export const ReloadSweeps: React.FC<ReloadSweepsProps> = ({ sweeps, org, testId }) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      {sweeps.map((swept) => (
        <div key={swept.loadedAt} className="flex flex-col gap-1">
          <span className="text-xs font-medium text-text-primary">
            {t('frozen.report.sweptFor', {
              date: formatStoredDate(swept.loadedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
            })}
          </span>
          <ForgeRunSweepResult result={swept.result} org={org} userNames={swept.userNames} />
          {/* Kept unasked, they end no run partial: what takes them is said. */}
          {changedKept(swept.result) > 0 && (
            <p className="text-[11px] text-text-secondary" data-testid={`${testId}-changed-kept`}>
              {t('frozen.report.sweptChangedKept', { records: changedKept(swept.result) })}
            </p>
          )}
        </div>
      ))}
    </div>
  );
};

/** What a sweep kept as changed since the load it swept, over every object. */
function changedKept(result: FrozenReloadSwept['result']): number {
  return result.objects.reduce((sum, object) => sum + object.keptChanged, 0);
}

/** The records a load created that the platform does not delete, per object, in words. */
function keptObjects(kept: NonNullable<FrozenLoadRecordsInfo['keptByThePlatform']>): string {
  return kept.map((object) => `${object.objectApiName} (${object.count})`).join(', ');
}

/** How far a load's last write may lie past its report's end, as two clocks read it. */
const REPORT_MARGIN_MS = 2 * 60_000;

/**
 * The report of the load the card shows, when the load is the one this tab
 * has the report of: the mapping keeps neither when a load began nor the
 * checkpoint it took, which only its report says. Undefined for a load of an
 * earlier session, or of another org.
 */
function reportOfTheLoad(
  records: FrozenLoadRecordsInfo,
  report: FrozenLoadReportInfo | undefined,
): FrozenLoadReportInfo | undefined {
  if (!report || report.orgId !== records.orgId || records.earlier) return undefined;
  const started = Date.parse(report.startedAt);
  const lastWrite = Date.parse(records.loadedAt);
  if (!Number.isFinite(started) || !Number.isFinite(lastWrite)) return undefined;
  const ended = started + report.durationMs + REPORT_MARGIN_MS;
  return lastWrite >= started - REPORT_MARGIN_MS && lastWrite <= ended ? report : undefined;
}

/** The calls of a load, or of its removal's result, no answer came for: those left open first. */
function callsOf<T>(of: { inFlightCall?: T; otherCalls?: T[] }): T[] {
  return [...(of.inFlightCall ? [of.inFlightCall] : []), ...(of.otherCalls ?? [])];
}

/** What tells a call of a load from its others. */
function callKey(call: FrozenLoadCallInfo): string {
  return `${call.jobId ?? call.objectApiName}@${call.at}`;
}

/** Props for {@link FrozenRemovalCall}. */
interface FrozenRemovalCallProps {
  call: FrozenLoadCallInfo;
  /** The call as the card names it: see `RemovalRunWords.callStopped` and `callBroke`. */
  named: string;
  /** The org the load wrote to, as the user knows it. */
  org: string;
  /** How the command line names the org: its alias, or a placeholder. */
  targetWord: string;
  /** A replay's call: its removal is named by its option alone. */
  replay: boolean;
}

/**
 * What settles at the person's word a call no sweep settles, and the command
 * that takes it: one no sweep can check, or one whose window holds what the
 * call or someone made, to be looked at first (`judged`).
 */
const FrozenCallWord: React.FC<Omit<FrozenRemovalCallProps, 'named'> & { judged?: boolean }> = ({
  call,
  org,
  targetWord,
  replay,
  judged = false,
}) => {
  const { t } = useTranslation();
  const word =
    call.jobId !== undefined
      ? `--accept-unread-job ${call.jobId}`
      : `--accept-unread-call ${call.objectApiName}@${call.at}`;
  return (
    <>
      <p className="text-[11px] text-text-secondary" data-testid="frozen-removal-call-word">
        {t(
          call.jobId !== undefined
            ? 'frozen.removal.callJobWord'
            : call.job
              ? 'frozen.removal.callJob'
              : judged
                ? 'frozen.removal.callJudged'
                : 'frozen.removal.callWord',
          { org, object: call.objectApiName },
        )}
      </p>
      <code className="text-[10px] font-mono text-text-primary wrap-break-word">
        {replay
          ? word
          : `sandforge frozen remove --config <file>.sandforge-frozen.json --target ${targetWord} ${word}`}
      </code>
      {!replay && targetWord === ALIAS_PLACEHOLDER && (
        <p className="text-[10px] text-text-secondary">{t('asCode.noAlias', { org })}</p>
      )}
    </>
  );
};

/**
 * Why a call stays named once the removal is through: a load's own reasons
 * here, a run's by the component Seed's and Sync's cards share.
 */
const FrozenCallStays: React.FC<
  Omit<FrozenRemovalCallProps, 'named' | 'call'> & { call: FrozenLoadCallResult }
> = ({ call, org, targetWord, replay }) => {
  const { t } = useTranslation();
  const { why } = call;
  switch (why?.code) {
    case 'runGone':
    case 'mayBeJob':
    case 'job':
      return <FrozenCallWord call={call} org={org} targetWord={targetWord} replay={replay} />;
    case 'recordsUnread':
    case 'failed':
      return (
        <p className="text-[10px] text-text-secondary wrap-break-word">
          {why.code === 'failed'
            ? why.said
            : t('frozen.removal.callRecordsUnread', { said: why.said })}
        </p>
      );
    default:
      return (
        <>
          <CallStaysReason why={why} said={call.said} call={call} org={org} />
          {call.unchecked && (
            <FrozenCallWord call={call} org={org} targetWord={targetWord} replay={replay} judged />
          )}
        </>
      );
  }
};

/**
 * A call of the load no answer came for that nothing settled — the one it was
 * killed during, or one that broke once it was out —, named on the
 * card as Seed's and Sync's pages name theirs, and what settles it: while
 * records of the load date its window, the removal with its sweep, which
 * takes what the load's user created there and settles the call once nothing
 * of it is left; once none is left to set the call in that window by, or
 * for a call that may have gone as a Bulk API job, which nothing names by its
 * id, the person's word, on the command line. Until then every load of the same data
 * into the org is refused for it, a reload's included. The card said nothing
 * of it: the reload was refused, and nothing on the page settled the call. A
 * Bulk API job the load named by its id is read back by it, by the removal or
 * the next load; the word is for one the org can no longer be asked about.
 */
const FrozenRemovalCall: React.FC<FrozenRemovalCallProps> = ({
  call,
  named,
  org,
  targetWord,
  replay,
}) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-0.5" data-testid="frozen-removal-call">
      <p className="text-[11px] text-status-warning">
        {t(call.jobId !== undefined ? 'frozen.removal.callJobNamed' : 'frozen.removal.callNamed', {
          call: named,
          org,
        })}
      </p>
      {call.datable ? (
        <p className="text-[11px] text-text-secondary" data-testid="frozen-removal-call-sweep">
          {t('frozen.removal.callSweep', { org })}
        </p>
      ) : (
        <FrozenCallWord call={call} org={org} targetWord={targetWord} replay={replay} />
      )}
    </div>
  );
};

/** Props for {@link FrozenLoadRemoval}. */
export interface FrozenLoadRemovalProps {
  /**
   * The records of the last load into the target the tab has selected, as the
   * sas mapping of that org names them; absent when no load went into it.
   */
  records: FrozenLoadRecordsInfo | undefined;
  /**
   * Read the module status again, once per answer to a removal: once the
   * load's records went, it carries the mark; once a removal is refused for a
   * load the sas no longer holds as shown, it names the one a removal takes now.
   */
  onAnswered: () => void;
  /** A load runs from this page: nothing is removed until it ends. */
  busy?: boolean;
  /** The report of the last load this tab ran: what took it back, and what it took first. */
  lastReport?: FrozenLoadReportInfo;
  /**
   * A reload into this org the extension refused, in its words, before it
   * wrote anything: a removal of the loads it replaces would leave records.
   * The card says so and offers to take this load back first, the records
   * changed since included, with the removal's own typed confirmation;
   * `onDismiss` once that removal is confirmed, or cancelled from the card.
   */
  reloadRefusal?: { message: string; onDismiss: () => void };
  /**
   * A replay of a checkpoint, whose loads its checkpoint's replays keep:
   * every request names it, and the card says "replay" where a load's says
   * "load". Absent for a load of the project's dataset.
   */
  replay?: FrozenReplayRef;
}

/**
 * The last load, and the removal of the records it created.
 *
 * Taking a load back used to mean a reload, whose purge deletes what the last
 * load wrote only to write the dataset again. This removes what the load
 * created and nothing else — the extension reads which records from the sas
 * mapping — with Forge's removal: the confirmation names the org, typed, the
 * records per object and what the target runs as they go, with the box that
 * mutes it; what the load linked to or reused stays. A removal
 * that left some of them in the org — kept, or refused — says so on the card,
 * which then offers to remove what is left. Once the last load's records all
 * went, the card offers the load before it whose records the loads after it
 * left in the org, and says so. A removal under way can be cancelled from the
 * card, as from Live Operations: it stops between two calls to the org, and
 * what it did not reach is offered for the next removal.
 */
export const FrozenLoadRemoval: React.FC<FrozenLoadRemovalProps> = ({
  records,
  onAnswered,
  busy = false,
  lastReport,
  reloadRefusal,
  replay,
}) => {
  const { t } = useTranslation();
  const run: FrozenRun = replay ? 'replay' : 'load';
  const words = RUN_WORDS[run];
  const orgs = useOrgStore((s) => s.orgs);
  const report = records ? reportOfTheLoad(records, lastReport) : undefined;
  const markOf = useRewoundMarks(report === undefined);
  const [confirming, setConfirming] = useState(false);
  const [includeChanged, setIncludeChanged] = useState(false);
  const { sweep, setSweep, ticks, setTicks, asked } = useRemovalSweep();
  /**
   * What the sweep's lists say, the load's then each other load's, while they
   * are shown: what fires as their records go is read with the load's.
   */
  const [sweepListings, setSweepListings] = useState<
    readonly ForgeSweepListing[] | 'failed' | null
  >(null);
  /** What the automation section's read covers, or that it failed: see `FrozenRemovalAutomation`. */
  const [automationRead, setAutomationRead] = useState<readonly string[] | 'failed' | undefined>(
    undefined,
  );
  /** The confirmation's box: the removal mutes what it fires, through the target's own bypass. */
  const [muteAutomation, setMuteAutomation] = useState(false);
  const removal = useBridgeMutation<RemoveAnswer>('frozen:remove', {
    responseType: 'frozen:remove:response',
    errorType: 'frozen:remove:error',
    timeoutMs: REMOVAL_TIMEOUT_MS,
  });
  // The removal runs under the id of the request that started it, as a load
  // does: Cancel stops it between two calls to the org, never in one, and its
  // answer says what went and what stays, which a removal later takes. Only
  // Live Operations could stop it, while the card said it was removing.
  const { requested: cancelRequested, cancel: cancelRemoval } = useOperationCancel(
    removal.requestId,
    {
      title: t('frozen.removal.cancelRefused'),
      message: t('frozen.removal.cancelRefusedDetail'),
    },
  );
  const removingLine = useWorkFocus<HTMLParagraphElement>(
    removal.loading ? (cancelRequested ? 'stopping' : 'removing') : null,
  );

  // Once per answer, whatever the caller hands in: a callback made anew on
  // every render of the page asked for the status again on every render the
  // status itself caused.
  const onAnsweredRef = useRef(onAnswered);
  useEffect(() => {
    onAnsweredRef.current = onAnswered;
  }, [onAnswered]);
  const answered = removal.data;
  useEffect(() => {
    if (answered) onAnsweredRef.current();
  }, [answered]);
  // A refusal is an answer too. Refused for a load the sas no longer held as
  // shown — another load recorded since — the card went on offering the one
  // it showed, and was refused again: the status is the page's, read once
  // when it opens, and opening the Load tab again read nothing.
  const refused = removal.error;
  useEffect(() => {
    if (refused) onAnsweredRef.current();
  }, [refused]);

  if (!records) return null;

  const targetOrg = orgs.find((o) => o.id === records.orgId);
  const org = orgDisplayName(targetOrg) || undefined;
  const date = formatStoredDate(records.loadedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown');
  /** A call of the load no answer came for, named as Seed's and Sync's pages name theirs. */
  const callNamed = (call: FrozenLoadCallInfo): string =>
    call.jobId !== undefined
      ? t('frozen.removal.callJobName', { job: call.jobId, object: call.objectApiName })
      : t(call.broke ? words.callBroke : words.callStopped, {
          count: call.rows,
          formatted: formatNumber(call.rows),
          object: call.objectApiName,
        });
  const callsOpen = callsOf(records);
  /** The calls the result names: its own, once the removal's sweep is through. */
  const resultCalls = removal.data ? callsOf(removal.data.result) : [];
  const created = records.created.reduce((sum, object) => sum + object.count, 0);
  const rewound = report
    ? markOf({
        orgId: records.orgId,
        startedAt: report.startedAt,
        endedAt: records.loadedAt,
        objects: report.perObject.map((object) => object.objectApiName),
        ...(report.checkpoint?.state === 'taken'
          ? { checkpointId: report.checkpoint.checkpointId }
          : {}),
      })
    : undefined;

  const confirmRemoval = (): void => {
    removal.mutate({
      targetOrgId: records.orgId,
      loadedAt: records.loadedAt,
      ...(includeChanged ? { includeChanged: true } : {}),
      ...asked,
      ...(muteAutomation ? { muteAutomation: true } : {}),
      ...replayOfKey(replayKeyOf(replay)),
    });
    setConfirming(false);
    // The way out the refused reload offered is taken: the load is going.
    reloadRefusal?.onDismiss();
  };

  /** Open the confirmation, with the records changed since included or not. */
  const askRemoval = (changedToo: boolean): void => {
    setIncludeChanged(changedToo);
    // A call its sweep can settle: ticked, as Sync's page ticks it, and said why.
    setSweep(callsOpen.some((call) => call.datable));
    setMuteAutomation(false);
    setConfirming(true);
  };

  /** The confirmation again, its sweep ticked by this gesture and its list read. */
  const askSweep = (): void => {
    setIncludeChanged(false);
    setSweep(true);
    setMuteAutomation(false);
    setConfirming(true);
  };

  /** What the sweep's lists say it takes, ticked: what fires as those records go. */
  const sweptObjects =
    sweep && sweepListings && sweepListings !== 'failed'
      ? [...new Set(sweepListings.flatMap((listing) => sweepTakenObjects(listing, ticks)))]
      : [];
  /** Nothing of the load left: the sweep alone is what the confirmation is for. */
  const sweepAlone = created === 0 && sweep;
  // A sweep is confirmed once what it takes has been read, and what fires as
  // it deletes it: before, the section had read the load's objects alone and
  // could say nothing ran, and the sweep's deletes fired their flows unasked.
  // A read of what fires that failed is said in the section, as it is of the
  // load's objects.
  const sweepHeld = !sweep
    ? undefined
    : sweepListings === 'failed'
      ? t('frozen.removal.heldUnread', { org: org ?? '' })
      : sweepListings === null ||
          (automationRead !== 'failed' &&
            !sweptObjects.every((object) => automationRead?.includes(object)))
        ? t('frozen.removal.heldReading', { org: org ?? '' })
        : undefined;
  // When the last removal ended, said with its mark above the action and not
  // in its place: a removal that left records in the org marked the load,
  // and the card offered nothing more while the status still counted them.
  const removedOn = records.removed
    ? (formatStoredDate(records.removed.removedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'))
    : undefined;
  let action: React.ReactNode = null;
  const removable = records.recorded && created > 0 && org !== undefined;
  const jobOpen = callsOpen.some((call) => call.jobId !== undefined);
  const removeAction = (
    <Button
      variant="secondary"
      size="sm"
      icon={<Trash2 size={11} />}
      loading={removal.loading}
      disabled={removal.loading || busy}
      onClick={() => askRemoval(false)}
      data-testid="frozen-removal-remove"
      className="self-start text-[11px]"
    >
      {records.removed ? t(words.removeLeft) : t(words.remove)}
    </Button>
  );
  if (!records.recorded) {
    action = (
      <p data-testid="frozen-removal-not-recorded" className="text-[11px] text-text-secondary">
        {t('frozen.removal.notRecorded')}
      </p>
    );
  } else if (created === 0 && jobOpen && org) {
    // Nothing the load names is left, and a job of it no answer came for: the
    // removal reads it back, and takes what it wrote once it has ended.
    action = removeAction;
  } else if (created === 0) {
    // Once a removal took them all, its mark alone says so; and what the
    // platform keeps is said below, not counted as nothing created.
    if (!records.removed && !records.keptByThePlatform) {
      action = (
        <p data-testid="frozen-removal-nothing" className="text-[11px] text-text-secondary">
          {t(words.nothingCreated)}
        </p>
      );
    } else if (records.removed && org) {
      // Nothing of the load left to remove: what the target's automation made
      // for it may be, a sweep that failed having left it, and the sweep
      // alone is offered, as for a run of Forge.
      action = (
        <Button
          variant="secondary"
          size="sm"
          icon={<Eraser size={11} />}
          loading={removal.loading}
          disabled={removal.loading || busy}
          onClick={askSweep}
          data-testid="frozen-removal-sweep-alone"
          className="self-start text-[11px]"
        >
          {t('frozen.removal.sweepAction')}
        </Button>
      );
    }
  } else if (!org) {
    action = (
      <p data-testid="frozen-removal-org-gone" className="text-[11px] text-text-secondary">
        {t(words.orgGone)}
      </p>
    );
  } else {
    action = removeAction;
  }

  return (
    <Card className="border border-subtle bg-surface-1">
      <CardBody>
        <div className="flex flex-col gap-2" data-testid="frozen-removal">
          <h2 className="text-sm font-semibold text-text-primary">
            {records.earlier ? t(words.titleEarlier) : t(words.title)}
          </h2>
          <p className="text-[11px] text-text-secondary" data-testid="frozen-removal-loaded">
            {t(words.loadedInto, { org: org ?? records.orgId, date })}
          </p>
          {records.earlier && (
            <p className="text-[11px] text-text-secondary" data-testid="frozen-removal-earlier">
              {t(words.earlierNote, { org: org ?? records.orgId })}
            </p>
          )}
          {resultCalls.length === 0 &&
            callsOpen.map((call) => (
              <FrozenRemovalCall
                key={callKey(call)}
                call={call}
                named={callNamed(call)}
                org={org ?? records.orgId}
                targetWord={targetOrg ? aliasWordOf(targetOrg) : ALIAS_PLACEHOLDER}
                replay={replay !== undefined}
              />
            ))}
          {/* Above what the card offers: the removal it opens is that one. */}
          {reloadRefusal && (
            <FrozenReloadRefused
              message={reloadRefusal.message}
              org={org ?? records.orgId}
              canTakeBack={removable && !removal.loading && !busy}
              onTakeBackLeaving={() => askRemoval(false)}
              onTakeBack={() => askRemoval(true)}
              onCancel={reloadRefusal.onDismiss}
            />
          )}
          {records.removed && removedOn !== undefined && (
            <ForgeRunRemovalMark mark={records.removed} date={removedOn} />
          )}
          {/* Never sent to be deleted: the platform deletes none of them, and
              sent, they were refused and the load offered for removal again. */}
          {records.keptByThePlatform && records.keptByThePlatform.length > 0 && (
            <p className="text-[11px] text-text-secondary" data-testid="frozen-removal-kept">
              {t(words.keptByThePlatform, {
                org: org ?? records.orgId,
                objects: keptObjects(records.keptByThePlatform),
              })}
            </p>
          )}
          {rewound && <RewoundMark mark={rewound} testId="frozen-removal-rewound" />}
          {action}
          {removal.loading && (
            <div className="flex flex-wrap items-center gap-2">
              <p
                ref={removingLine}
                role="status"
                tabIndex={-1}
                className="text-[11px] text-text-secondary focus:outline-hidden"
                data-testid="frozen-removal-removing"
              >
                {cancelRequested ? t('frozen.removal.stopping') : t(words.removing)}
              </p>
              {removal.requestId && (
                <Button
                  variant="danger"
                  size="sm"
                  icon={<Square size={11} />}
                  disabled={cancelRequested}
                  focusableWhenDisabled
                  onClick={cancelRemoval}
                  data-testid="frozen-removal-cancel"
                  className="text-[11px]"
                >
                  {t('frozen.removal.cancel')}
                </Button>
              )}
            </div>
          )}
          {removal.error && (
            <ErrorBanner
              message={
                frozenErrorWords(
                  { code: removal.errorCode ?? undefined },
                  t,
                  (id) =>
                    orgDisplayName(
                      orgs.find((o) => o.id === id),
                      id,
                    ),
                  run,
                ) ??
                removalRefusalWords(t, removal, { org: org ?? '' }) ??
                removal.error
              }
              // Said as a run sent twice, its hint told of records written twice.
              code={removal.errorCode === 'DUPLICATE' ? undefined : removal.errorCode}
              data-testid="frozen-removal-error"
            />
          )}
          {resultCalls.map((resultCall) => (
            <div
              key={callKey(resultCall)}
              className="flex flex-col gap-0.5"
              data-testid="frozen-removal-call-result"
            >
              <p
                className={`text-[11px] ${resultCall.settled ? 'text-text-secondary' : 'text-status-warning'}`}
              >
                {t(
                  resultCall.settled
                    ? 'frozen.removal.callSettled'
                    : 'frozen.removal.callStillNamed',
                  { call: callNamed(resultCall), org: org ?? records.orgId },
                )}
              </p>
              {/* Why it stays named: what is left, and what takes it. */}
              {!resultCall.settled && (
                <FrozenCallStays
                  call={resultCall}
                  org={org ?? records.orgId}
                  targetWord={targetOrg ? aliasWordOf(targetOrg) : ALIAS_PLACEHOLDER}
                  replay={replay !== undefined}
                />
              )}
            </div>
          ))}
          {removal.data && (
            <ForgeRunRemovalResult
              result={removal.data.result}
              org={org ?? records.orgId}
              subject={replay ? 'replay' : 'load'}
              {...(leftOpenAlone(removal.data.result) ? { titleKey: words.leftOpen } : {})}
              {...(removable && !removal.loading && !busy ? { onTakeBackMade: askSweep } : {})}
            />
          )}
          {/* What its sweep took and left for each other load it swept: run
              for real, that was left in the org, and said nowhere. */}
          {removal.data?.result.otherLoadSweeps && (
            <ReloadSweeps
              sweeps={removal.data.result.otherLoadSweeps}
              org={org ?? records.orgId}
              testId="frozen-removal-other-sweeps"
            />
          )}
          {/* Under a removal that ended, which took back what the load created
              alone: the load's report offers the rewind until then. */}
          {records.removed && (
            <RewindBeforeRun
              checkpoint={report?.checkpoint}
              orgId={records.orgId}
              beside="load"
              compact
              leftByRemoval={records.removed.kept + records.removed.refused > 0}
              muted={report?.mutedAutomation !== undefined}
              testId="frozen-removal-checkpoint"
            />
          )}
        </div>
      </CardBody>
      <DangerConfirm
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={confirmRemoval}
        // A sweep alone deletes what its list takes, none of the load's
        // records, which went: said in the removal's words, it named them, and
        // what an earlier removal "left" over no record.
        title={
          sweepAlone
            ? t(words.sweepAloneTitle, { org: org ?? '' })
            : t(words.removeTitle, { org: org ?? '' })
        }
        description={
          sweepAlone
            ? t(words.sweepAloneDescription, { org: org ?? '' })
            : `${t(words.removeDescription, { org: org ?? '' })} ${t(words.changedRule, { org: org ?? '' })}`
        }
        confirmText={org ?? ''}
        confirmLabel={removalConfirmLabel(t, records.created, sweep)}
        {...(sweepHeld !== undefined ? { held: sweepHeld } : {})}
      >
        {!sweepAlone && (
          <ForgeRunRemovalPlan
            plan={records.created}
            linked={records.linked}
            {...(removedOn !== undefined ? { leftBy: removedOn } : {})}
          />
        )}
        {/* A sweep alone fires what goes with what its list takes, and nothing before. */}
        {(created > 0 || sweptObjects.length > 0) && (
          <FrozenRemovalAutomation
            orgId={records.orgId}
            loadedAt={records.loadedAt}
            org={org ?? ''}
            sweptObjects={sweptObjects}
            mute={{ checked: muteAutomation, onChange: setMuteAutomation }}
            onRead={setAutomationRead}
            {...replayOfKey(replayKeyOf(replay))}
          />
        )}
        <label className="flex items-center gap-2 mt-2 cursor-pointer">
          <input
            type="checkbox"
            checked={includeChanged}
            onChange={(e) => setIncludeChanged(e.target.checked)}
            data-testid="frozen-removal-include-changed"
          />
          {t(words.includeChanged)}
        </label>
        {/* Ticked unasked only for a call its sweep can settle, as Sync's page
            ticks it, and the confirmation waits for its list: otherwise never, a
            sweep deleting records the load did not write. Alone, it is what the
            confirmation is for. */}
        {created > 0 && (
          <label className="flex items-center gap-2 mt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={sweep}
              onChange={(e) => setSweep(e.target.checked)}
              data-testid="frozen-removal-sweep-toggle"
            />
            {t(words.sweep)}
          </label>
        )}
        {sweep && confirming && (
          <FrozenRemovalSweep
            orgId={records.orgId}
            loadedAt={records.loadedAt}
            org={org ?? ''}
            ticks={ticks}
            onTicksChange={setTicks}
            onListings={setSweepListings}
            {...replayOfKey(replayKeyOf(replay))}
          />
        )}
      </DangerConfirm>
    </Card>
  );
};
