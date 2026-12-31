import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, Play, RotateCw, ShieldCheck, Square } from 'lucide-react';
import type {
  BaseMessage,
  ErrorHint,
  ForgeFieldRefusal,
  FrozenExcludedObject,
  FrozenFieldRemoval,
  FrozenLoadPlanInfo,
  FrozenLoadProgress,
  FrozenLoadReportInfo,
  FrozenLoadResponse,
  FrozenReloadSweep as FrozenReloadSwept,
  FrozenReloadSweepListing,
  FrozenSentAgainForALock,
  FrozenSmallerCalls,
  FrozenVerifyVerdict,
  FrozenWrittenBeforeStop,
  MutedAutomation,
  RunCheckpointInfo,
} from '@sandforge/shared';
import {
  checksNotMade,
  sweepTakenObjects,
  translateError,
  orgDisplayName,
  picklistValuesRewritten,
} from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { useFrozenStore } from '../../stores/useFrozenStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { Card, CardBody } from '../../components/ui/Card';
import { DataTable } from '../../components/ui/DataTable';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { KPICard } from '../../components/ui/KPICard';
import { LinkedWithoutLines } from '../../components/ui/LinkedWithoutLines';
import { OrgDropdown } from '../../components/ui/OrgDropdown';
import { LazyOrgRibbon } from '../../components/ui/lazyOrgRibbon';
import { ribbonOrg } from '../../components/ui/ribbonOrg';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { useOperationCancel } from '../../hooks/useOperationCancel';
import { actStarted, useOutcomeFocus, useWorkFocus } from '../../hooks/useOutcomeFocus';
import { useFrozenMutation } from './useFrozenBridge';
import {
  FrozenLoadRemoval,
  FrozenReloadSweep,
  FrozenRemovalAutomation,
  ReloadSweeps,
  deletedSinceReport,
} from './FrozenLoadRemoval';
import { useRemovalSweep, type RemovalSweepAsked } from '../Forge/ForgeRemovalSweep';
import { TakeCheckpointNow } from '../../components/ui/TakeCheckpointNow';
import { failureReasons, purgeFailureReasons } from './frozenFailureReasons';
import type { FrozenFailureReason } from './frozenFailureReasons';
import { unresolvedCycleLookups, unresolvedLinks } from './frozenUnresolvedLinks';
import { WRITE_RUN_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { AutomationMuteBox } from '../../components/ui/AutomationMuteBox';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { objectAdminText, type ObjectAdminStep } from '../../utils/objectAdminText';
import { FrozenLoadEmails } from './FrozenLoadEmails';
import { isOfACalendar } from './calendarLeftOut';
import {
  formatNumber,
  roundedUpMegabytes,
  formatPercent,
  formatEstimateSec,
} from '../../utils/formatters';
import { FrozenLoadAutomation } from './FrozenLoadAutomation';
import { FrozenKeptUnderDeactivated } from './FrozenKeptUnderDeactivated';
import { FrozenDeclaredDefaults } from './FrozenDeclaredDefaults';
import { FrozenPicklistValues } from './FrozenPicklistValues';
import { FrozenPricesStoodForLines } from './FrozenPricesStoodForLines';
import { ForgeDirectRelations } from '../Forge/ForgeDirectRelations';
import { FrozenAsCode } from './FrozenAsCode';
import { frozenVerdictShown } from './frozenVerdictShown';
import {
  CheckpointFirstEstimate,
  CheckpointFirstOption,
} from '../../components/ui/CheckpointFirstOption';
import {
  MutedAutomationResult,
  mutedAfterErrorOf,
} from '../../components/ui/MutedAutomationResult';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { EmailRelationsUntied } from '../shared/EmailRelationsUntied';
import { RecordTypesGivenSection, stillRanOf } from '../shared/RecordTypeGivenLine';
import { ListPricesLeftOutLine } from '../shared/ListPricesLeftOutLine';
import { SentAgainForALockLine } from '../shared/SentAgainForALockLine';
import { SmallerCallsList } from '../shared/SmallerCallsList';
import { ValuesSetSince } from '../shared/ValuesSetSince';
import { WrittenBeforeStop, writtenAfterErrorOf } from '../shared/WrittenBeforeStop';
import { useMessageListener } from '../../hooks/useMessageBus';
import { runCheckpointOf } from '../../utils/runCheckpoint';
import { storageCountedWords } from '../../utils/storageCounted';
import { operationText } from '../../utils/operationWords';
import { orgsToPick } from '../../utils/orgFormatters';
import { useRunNoteText } from '../../utils/useRunNotes';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { withColon, semicolon } from '../../i18n/typography';

/**
 * The code the extension refuses a reload with, before anything is written,
 * when a removal of the loads it replaces would leave records in the org.
 */
const RELOAD_LEAVES_RECORDS = 'REPLACE_LEAVES_RECORDS';

/** The requests a reload is refused on: the load, and its preview. */
const RELOAD_REQUESTS: ReadonlySet<string> = new Set(['frozen:load', 'frozen:load:preview']);

/** What a line of the records sent again for a lock begins with, by the write they are. */
const LOCK_RESENT_LEAD: Record<FrozenSentAgainForALock['write'], string> = {
  insert: 'runResults.sentAgainForALock.lead',
  placeholder: 'frozen.report.sentAgainForALockOf.placeholder',
  update: 'runResults.sentAgainForALock.leadOfUpdates',
  delete: 'frozen.report.sentAgainForALockOf.delete',
};

/**
 * What a load a cancel or a failure stopped sent again for a lock before it,
 * as its error carries it (`sentAgainForALock`): read from the host's
 * message, each kept only when it reads as one of a write the page knows.
 */
function lockResentAfterErrorOf(value: unknown): FrozenSentAgainForALock[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is FrozenSentAgainForALock => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { objectApiName, write, rows, written, stillLocked } = entry as Record<string, unknown>;
    return (
      typeof objectApiName === 'string' &&
      typeof write === 'string' &&
      Object.keys(LOCK_RESENT_LEAD).includes(write) &&
      typeof rows === 'number' &&
      rows > 0 &&
      typeof written === 'number' &&
      typeof stillLocked === 'number'
    );
  });
}

/** The kinds of write a limit of the target's automation may refuse a call of. */
const SMALLER_CALL_WRITES: ReadonlyArray<unknown> = [
  'insert',
  'update',
  'delete',
] satisfies ReadonlyArray<FrozenSmallerCalls['write']>;

/**
 * What a limit of the target's automation cost a load a cancel or a failure
 * stopped, as its error carries it (`smallerCalls`): each kept only when it
 * reads as one.
 */
function smallerCallsAfterErrorOf(value: unknown): FrozenSmallerCalls[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is FrozenSmallerCalls => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { objectApiName, write, notes } = entry as Record<string, unknown>;
    return (
      typeof objectApiName === 'string' &&
      SMALLER_CALL_WRITES.includes(write) &&
      Array.isArray(notes) &&
      notes.every((note) => typeof note === 'string')
    );
  });
}

/**
 * What the sweeps asked with a reload did, as the error that ended it carries
 * them (`sweeps`), or none: read from the host's message, each kept only when
 * it reads as one.
 */
function reloadSweepsOf(value: unknown): FrozenReloadSwept[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is FrozenReloadSwept => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { loadedAt, result } = entry as Record<string, unknown>;
    if (typeof loadedAt !== 'string' || typeof result !== 'object' || result === null) {
      return false;
    }
    const { status, objects, unread, handWork } = result as Record<string, unknown>;
    return (
      typeof status === 'string' &&
      Array.isArray(objects) &&
      Array.isArray(unread) &&
      Array.isArray(handWork)
    );
  });
}

/** Props for the load tab. */
export interface FrozenLoadTabProps {
  /** Refetch the module status after a mutation completed. */
  onRefetchStatus: () => void;
}

/**
 * The mark of a progress line: a step, a step done, one that failed — an
 * object, a reload's purge, the placeholders or a pass a write of its own
 * threw at among them, and a check before the first write that refused the
 * load — or one a cancel stopped part way: an object while it was written, a
 * reload's purge, the placeholders, a pass after the inserts. Stopped is a
 * warning, as a load that ended with errors is. Marked as a step, what the
 * cancel stopped read as still going; marked done, as done whole beside what
 * was.
 */
const PROGRESS_VARIANTS: Record<FrozenLoadProgress['status'], BadgeVariant> = {
  started: 'info',
  done: 'success',
  error: 'error',
  stopped: 'warning',
};

/** A block of the load's options: how it runs, or what it accepts of the target. */
const optionBlockClass = 'flex min-w-0 flex-col gap-2 rounded-sm border border-subtle p-3';

/** The name of a block of options, read as the name of its group. */
const optionLegendClass = 'px-1 text-xs font-semibold text-text-primary';

/** What refused a field records went in without, as the report names it. */
const REFUSED_BY_KEYS: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'runResults.writtenWithoutFields.byValidationRule',
  'restricted-picklist': 'runResults.writtenWithoutFields.byRestrictedPicklist',
  'lookup-filter': 'runResults.writtenWithoutFields.byLookupFilter',
  'inactive-owner': 'runResults.writtenWithoutFields.byInactiveOwner',
  'invalid-email': 'runResults.writtenWithoutFields.byInvalidEmail',
};

/** Why the load left a field out of what it wrote, by the code its report keeps. */
const REMOVED_WHY_KEYS: Readonly<Record<FrozenFieldRemoval['reason'], string>> = {
  'not-in-target': 'frozen.report.removedWhy.notInTarget',
  'not-createable': 'frozen.report.removedWhy.notCreateable',
  'may-hold-masks': 'frozen.report.removedWhy.mayHoldMasks',
};

/** What a reload's purge would take, by the preview's plan: records deleted, and deactivated. */
function purgeOf(plan: FrozenLoadPlanInfo): { deleted: number; deactivated: number } {
  return plan.perObject.reduce(
    (sum, o) => ({
      deleted: sum.deleted + o.toPurge,
      deactivated: sum.deactivated + o.toDeactivate,
    }),
    { deleted: 0, deactivated: 0 },
  );
}

/** Sum a numeric field across per-object load results. */
function sumPerObject(
  report: FrozenLoadReportInfo,
  pick: (o: FrozenLoadReportInfo['perObject'][number]) => number,
): number {
  return report.perObject.reduce((sum, o) => sum + pick(o), 0);
}

/**
 * Whether a load changed the org: it inserted a record, or its reload purged
 * one — deleted or deactivated it. Pass 2 and the statuses only update what
 * the load itself inserted.
 */
function loadWrote(report: FrozenLoadReportInfo): boolean {
  const purged = [
    ...Object.values(report.purge.deleted),
    ...Object.values(report.purge.deactivated),
  ];
  return sumPerObject(report, (o) => o.inserted) > 0 || purged.some((count) => count > 0);
}

/**
 * The fields the target encrypts that a load leaves out, or would, as the
 * dataset may hold their masks, each with the records that held a value; ''
 * when it leaves out none.
 */
function maybeMasks(removals: readonly FrozenFieldRemoval[] | undefined): string {
  return (removals ?? [])
    .filter((removal) => removal.reason === 'may-hold-masks')
    .map(
      (removal) =>
        `${removal.objectApiName}.${removal.field} (${formatNumber(removal.affectedRecords)})`,
    )
    .join(', ');
}

/**
 * What the target's admin has to do for the objects a load does not send, by
 * the cause each is left out for: deploy it and give Read and Create on it,
 * or give Create on it. An object of a report kept before the cause was given
 * is not guessed at from the extension's English.
 */
function excludedAdminSteps(excluded: readonly FrozenExcludedObject[]): ObjectAdminStep[] {
  return excluded.flatMap((o) => (o.cause ? [{ object: o.objectApiName, need: o.cause }] : []));
}

/**
 * Why a load does not send an object, in the page's language: from the cause
 * it is left out for, with the target's own words quoted, or the records it
 * leaves counted. One of a report kept before those were given — no cause,
 * or no count of what an object the target takes no insert of leaves — keeps
 * the extension's English, with its object. Shown in English whatever the
 * page's language, though the cause said which it was.
 */
function excludedReasonOf(
  o: FrozenExcludedObject,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (o.cause === 'notInTarget') {
    const why = t('frozen.report.excludedWhy.notInTarget', { object: o.objectApiName });
    return o.detail
      ? `${why} ${t('frozen.report.excludedWhy.orgSaid', { detail: o.detail })}`
      : why;
  }
  if (o.cause === 'notCreateable' && o.records !== undefined) {
    return t('frozen.report.excludedWhy.notCreateable', {
      object: o.objectApiName,
      count: o.records,
    });
  }
  return `${withColon(o.objectApiName)} ${o.reason}`;
}

/** The rows of a table of failure reasons, one per object, status code and message. */
function reasonRows(
  reasons: readonly FrozenFailureReason[],
  noteText: (text: string) => string,
): Array<Record<string, unknown>> {
  return reasons.map((reason) => ({
    key: `${reason.objectApiName}\u0000${reason.statusCode}\u0000${reason.message}`,
    object: reason.objectApiName,
    statusCode: reason.statusCode,
    message: noteText(reason.message),
    count: reason.count,
    // What the reason means and what to do, as the other modules say it: the
    // table showed the platform's code and the org's words alone.
    hint: translateError(
      reason.statusCode ? `${withColon(reason.statusCode)} ${reason.message}` : reason.message,
    ),
  }));
}

/**
 * Per object, what a reload purged of the records earlier loads created —
 * deleted, or deactivated where the configuration names a field for it — in
 * the order the purge reached them.
 */
function purgedRows(purge: FrozenLoadReportInfo['purge']): Array<Record<string, unknown>> {
  const objects = new Set([...Object.keys(purge.deleted), ...Object.keys(purge.deactivated)]);
  return [...objects].map((objectApiName) => ({
    key: objectApiName,
    object: objectApiName,
    deleted: purge.deleted[objectApiName] ?? 0,
    deactivated: purge.deactivated[objectApiName] ?? 0,
  }));
}

/**
 * Load tab: target sandbox + pilot toggle, entry guards visibility,
 * per-phase progress, the full load report (removals, placeholders,
 * anti-duplicate skips) and the chained post-load verdict.
 */
export const FrozenLoadTab: React.FC<FrozenLoadTabProps> = ({ onRefetchStatus }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const orgs = useOrgStore((s) => s.orgs);
  const status = useFrozenStore((s) => s.status);
  const config = useFrozenStore((s) => s.config);
  const progress = useFrozenStore((s) => s.progress);
  const clearProgress = useFrozenStore((s) => s.clearProgress);
  const loadReport = useFrozenStore((s) => s.loadReport);
  const reportHeading = useOutcomeFocus<HTMLHeadingElement>(loadReport);
  const setLoadReport = useFrozenStore((s) => s.setLoadReport);
  const verdict = useFrozenStore((s) => s.verdict);
  const setVerdict = useFrozenStore((s) => s.setVerdict);
  const lastError = useFrozenStore((s) => s.lastError);
  const setLastError = useFrozenStore((s) => s.setLastError);

  const targetOrgId = useFrozenStore((s) => s.targetOrgId);
  const setTargetOrgId = useFrozenStore((s) => s.setTargetOrgId);
  const [pilot, setPilot] = useState(false);
  const [reload, setReload] = useState(false);
  /** The box beside Load: the load mutes the target's automation, through its own bypass. */
  const [muteAutomation, setMuteAutomation] = useState(false);
  /**
   * The box under it: the load writes although the target delivers the
   * emails what still runs sends, or would not say. Never ticked unasked:
   * unticked, such a load is refused before it writes, as a seed is.
   */
  const [acceptEmails, setAcceptEmails] = useState(false);
  /**
   * The box beside it: the load writes although the target runs flows, Apex
   * triggers, processes or workflow rules as the records go in, or would not
   * say what it runs. Never ticked unasked: unticked, such a load is refused
   * before it writes, as a clone is; Preview names what runs.
   */
  const [acceptAutomation, setAcceptAutomation] = useState(false);
  /** The option beside it: the load takes a checkpoint of what it writes first. */
  const [checkpointFirst, setCheckpointFirst] = useState(false);
  /** What became of the checkpoint of a load its error ended, as the error says. */
  const [checkpointAfterError, setCheckpointAfterError] = useState<RunCheckpointInfo | undefined>(
    undefined,
  );
  /**
   * What the sweep asked with a reload did before a cancel or a failure ended
   * it, as the error says: its deletes were said only in the audit trail,
   * under a message that the load had purged nothing.
   */
  const [sweepsAfterError, setSweepsAfterError] = useState<FrozenReloadSwept[]>([]);
  /**
   * What the mute of a load a cancel or a failure ended assigned and took
   * back, as the error says: a reload stopped in its sweep, run on the trap
   * org, named nothing of the set the org had assigned and taken back.
   */
  const [mutedAfterError, setMutedAfterError] = useState<MutedAutomation | undefined>(undefined);
  /**
   * What a load a cancel or a failure stopped sent again for a lock before
   * it, as the error says: no report follows such a load, and its sends
   * again were in the writer's log alone.
   */
  const [lockResentAfterError, setLockResentAfterError] = useState<FrozenSentAgainForALock[]>([]);
  const [smallerCallsAfterError, setSmallerCallsAfterError] = useState<FrozenSmallerCalls[]>([]);
  /**
   * What a load a cancel or a failure stopped had written per object before
   * it, as the error says: no report follows such a load, and what it
   * created per object was in the extension's English alone.
   */
  const [writtenAfterError, setWrittenAfterError] = useState<FrozenWrittenBeforeStop[]>([]);
  const [writeEncrypted, setWriteEncrypted] = useState(false);
  // A dataset whose manifest does not say its extraction left out the
  // encrypted fields it read masked may hold their masks: its load leaves out
  // the fields the target encrypts unless told to write them.
  const encryptedUnchecked =
    status?.manifest != null && status.manifest.coverage?.encryptedNotKept === undefined;

  // A load goes on in the extension until it ends, and answers then: held to
  // thirty minutes, a large one lost its page and its Cancel while it wrote.
  const loadMutation = useFrozenMutation<FrozenLoadResponse['payload']>('frozen:load', {
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
    runOutlivesWait: true,
  });
  // Read before anything is written: the target is asked what the load reads
  // before its first write, and the purge a reload would run is planned.
  const previewMutation = useFrozenMutation<{ plan: FrozenLoadPlanInfo }>('frozen:load:preview', {
    timeoutMs: 600_000,
  });
  // The load runs under the id of the request that started it: Cancel sends
  // it on `execution:abort`, as Live Operations' Cancel does, and the load
  // stops before its next write. The page had no Cancel, and could not have
  // named the load: its id was minted where the page never saw it.
  const loadRequestId = loadMutation.requestId;
  // The mutation is reset as its error is taken: the last id sent stays here,
  // for the error that says what became of its checkpoint.
  const lastLoadId = useRef<string | null>(null);
  // Said once the load reports: until then the keyboard stays on its button.
  const loadingTitle = useWorkFocus<HTMLHeadingElement>(
    loadMutation.loading && progress.length > 0 ? 'loading' : null,
  );
  useEffect(() => {
    if (loadRequestId !== null) lastLoadId.current = loadRequestId;
  }, [loadRequestId]);
  useMessageListener<
    BaseMessage & {
      payload?: {
        checkpoint?: unknown;
        sweeps?: unknown;
        mutedAutomation?: unknown;
        sentAgainForALock?: unknown;
        smallerCalls?: unknown;
        writtenPerObject?: unknown;
      };
    }
  >('frozen:load:error', (msg) => {
    if (msg.correlationId === lastLoadId.current) {
      setCheckpointAfterError(runCheckpointOf(msg.payload?.checkpoint));
      setSweepsAfterError(reloadSweepsOf(msg.payload?.sweeps));
      setMutedAfterError(mutedAfterErrorOf(msg.payload?.mutedAutomation));
      setLockResentAfterError(lockResentAfterErrorOf(msg.payload?.sentAgainForALock));
      setSmallerCallsAfterError(smallerCallsAfterErrorOf(msg.payload?.smallerCalls));
      setWrittenAfterError(writtenAfterErrorOf(msg.payload?.writtenPerObject));
    }
  });
  const { requested: cancelRequested, cancel: cancelLoad } = useOperationCancel(loadRequestId, {
    title: t('frozen.load.cancelRefused'),
    message: t('frozen.load.cancelRefusedDetail'),
  });
  const verdictShown =
    verdict && frozenVerdictShown(verdict.status, checksNotMade(verdict.checks).length > 0);
  const verifyMutation = useFrozenMutation<{ verdict: FrozenVerifyVerdict }>('frozen:verify', {
    responseType: 'frozen:verify:result',
    timeoutMs: 300_000,
  });

  useEffect(() => {
    if (loadMutation.data?.report) {
      setLoadReport(loadMutation.data.report);
      onRefetchStatus();
    }
  }, [loadMutation.data, setLoadReport, onRefetchStatus]);

  // A load that ends on an error — cancelled, or failed part way — keeps in
  // its mapping what it wrote, and the card below offers to remove it once
  // the status is read again. Read once per error: one the store kept from
  // before this tab was shown was read for by the tab that heard it.
  const seenError = useRef(lastError);
  useEffect(() => {
    if (lastError === seenError.current) return;
    seenError.current = lastError;
    if (lastError?.source === 'frozen:load') onRefetchStatus();
  }, [lastError, onRefetchStatus]);

  /*
   * No target until one is picked. Defaulted to the side panel's org — the
   * org the Extract tab had just read from — the first click of the tab was a
   * load into the dataset's own source, refused in English.
   */
  const effectiveTarget = targetOrgId;
  const sourceOrgId = status?.manifest?.source.orgId;
  const targetIsSource = effectiveTarget !== '' && effectiveTarget === sourceOrgId;
  const ids = {
    pickTarget: useId(),
    pilotHint: useId(),
    reloadHint: useId(),
  };
  /** No target to load into: none picked, or the dataset's source, which a load refuses. */
  const noTarget = effectiveTarget === '' || targetIsSource;
  // A verification checks the last load into the org it is asked about.
  // Offered once any org had a load, Verify on an org no load went into
  // ended in NO_LOAD; the extension's refusal stays behind this.
  const loadedIntoTarget =
    status?.lastLoads.some((load) => load.orgId === effectiveTarget) === true;
  const noLoadIntoTarget = status !== null && effectiveTarget !== '' && !loadedIntoTarget;
  const targetName = orgDisplayName(
    orgs.find((o) => o.id === effectiveTarget),
    effectiveTarget,
  );
  const protectedOrgs = config?.protectedOrgIds?.length ?? 0;
  const loadsIntoTarget = (status?.loadRecords ?? []).filter(
    (load) => load.orgId === effectiveTarget,
  );
  const targetRecords = loadsIntoTarget.find((load) => !load.forItsCall);
  /** Beside it, the load a call no answer came for is all that is left of: every load is refused for it. */
  const targetCallRecords = loadsIntoTarget.find((load) => load.forItsCall);
  /** What a removal took since of the load the report is of, whichever org is selected now. */
  const reportDeleted =
    loadReport &&
    deletedSinceReport(
      status?.loadRecords?.find((load) => load.orgId === loadReport.orgId && !load.forItsCall),
      loadReport,
    );

  // A reload refused for the records it would leave is said on the card of
  // the load it would replace, with the way out: taking that load back.
  const reloadRefused =
    lastError !== null &&
    RELOAD_REQUESTS.has(lastError.source) &&
    lastError.code === RELOAD_LEAVES_RECORDS
      ? lastError
      : null;
  const refusalOnCard = reloadRefused !== null && targetRecords !== undefined;
  /** Leave the refused reload behind: asked again, or of another org, it is read again. */
  const dismissRefusal = (): void => {
    if (reloadRefused !== null) setLastError(null);
  };

  const loadOptions = (): Record<string, unknown> => ({
    targetOrgId: effectiveTarget,
    ...(pilot ? { pilot: true } : {}),
    ...(reload ? { reload: true } : {}),
    ...(encryptedUnchecked && writeEncrypted ? { writeEncrypted: true } : {}),
    // Asked of the preview too, which says what it would hold and cost.
    ...(checkpointFirst ? { checkpointFirst: {} } : {}),
    // And what the emails come to: the preview plans the mute, assigning
    // nothing, and says whether a load would be refused for them.
    ...(muteAutomation ? { muteAutomation: true } : {}),
    ...(acceptEmails ? { acceptEmails: true } : {}),
    // And whether a load would be refused for what runs as it writes.
    ...(acceptAutomation ? { acceptAutomation: true } : {}),
  });

  /** Send the load; `sweepAsked`, the sweep its reload's confirmation ticked. */
  const handleLoad = (
    sweepAsked: RemovalSweepAsked['asked'] & { includeChanged?: true } = {},
  ): void => {
    actStarted();
    dismissRefusal();
    clearProgress();
    setLoadReport(null);
    setVerdict(null);
    setCheckpointAfterError(undefined);
    setSweepsAfterError([]);
    setMutedAfterError(undefined);
    setLockResentAfterError([]);
    setSmallerCallsAfterError([]);
    setWrittenAfterError([]);
    previewMutation.reset();
    loadMutation.mutate({ ...loadOptions(), ...sweepAsked });
  };

  /*
   * A reload deletes from the target what earlier loads created and this one
   * does not find again. Ticked, the box said nothing of it, and Run load ran
   * it with no confirmation: only Preview stated the purge. Now the button
   * says Delete and reload, and a reload that would delete or deactivate
   * anything asks first, with what the preview's plan counts. A pilot's reload purges
   * nothing, and asks nothing.
   */
  const purges = reload && !pilot;
  /** What the reload being confirmed would purge, by its plan; null when none is asked. */
  const [reloadPurge, setReloadPurge] = useState<ReturnType<typeof purgeOf> | null>(null);
  /**
   * The confirmation's sweep: what the target's automation made for the loads
   * the reload replaces, which its purge alone leaves. Never ticked unasked.
   */
  const reloadSweep = useRemovalSweep();
  const { setSweep: setReloadSweep } = reloadSweep;
  /**
   * With the sweep: take too what it finds changed since the load it sweeps,
   * as a removal's box takes the records changed since. Kept otherwise, said
   * kept, and the reload is not partial for it. Never ticked unasked.
   */
  const [reloadIncludeChanged, setReloadIncludeChanged] = useState(false);
  /** What the sweep's lists say, while they are shown: what fires as their records go is read with the purge's. */
  const [reloadSweepListings, setReloadSweepListings] = useState<
    readonly FrozenReloadSweepListing[] | 'failed' | null
  >(null);
  /** What the automation section's read covers, or that it failed: see `FrozenRemovalAutomation`. */
  const [reloadAutomationRead, setReloadAutomationRead] = useState<
    readonly string[] | 'failed' | undefined
  >(undefined);
  /** What the sweep's lists say it takes, ticked: what fires as those records go. */
  const reloadSweptObjects =
    reloadSweep.sweep && reloadSweepListings && reloadSweepListings !== 'failed'
      ? [
          ...new Set(
            reloadSweepListings.flatMap(({ listing }) =>
              sweepTakenObjects(listing, reloadSweep.ticks),
            ),
          ),
        ]
      : [];
  // Confirmed once what the sweep takes has been read, and what fires as it
  // deletes it, as a removal's sweep is: before, the section had read the
  // purge's objects alone, and the sweep's deletes would fire their flows unasked.
  const reloadSweepHeld = !reloadSweep.sweep
    ? undefined
    : reloadSweepListings === 'failed'
      ? t('frozen.load.reloadConfirm.heldUnread', { org: targetName })
      : reloadSweepListings === null ||
          (reloadAutomationRead !== 'failed' &&
            !reloadSweptObjects.every((object) => reloadAutomationRead?.includes(object)))
        ? t('frozen.load.reloadConfirm.heldReading', { org: targetName })
        : undefined;
  /** A reload asked for whose plan the preview is reading. */
  const [reloadAwaitingPlan, setReloadAwaitingPlan] = useState(false);
  /** The plan of a reload into the target as it is asked now, or undefined. */
  const reloadPlanOf = (
    candidate: FrozenLoadPlanInfo | undefined,
  ): FrozenLoadPlanInfo | undefined =>
    candidate &&
    candidate.orgId === effectiveTarget &&
    candidate.mode.reload &&
    !candidate.mode.pilot
      ? candidate
      : undefined;
  /** Ask before a reload that purges anything; load at once one that purges nothing. */
  const confirmOrLoad = (reloadPlan: FrozenLoadPlanInfo): void => {
    const purge = purgeOf(reloadPlan);
    if (purge.deleted + purge.deactivated > 0) {
      setReloadSweep(false);
      setReloadIncludeChanged(false);
      setReloadPurge(purge);
    } else handleLoad();
  };
  const handleRun = (): void => {
    if (!purges) {
      handleLoad();
      return;
    }
    const known = reloadPlanOf(previewMutation.data?.plan);
    if (known) {
      confirmOrLoad(known);
      return;
    }
    dismissRefusal();
    setReloadAwaitingPlan(true);
    previewMutation.mutate(loadOptions());
  };
  // The preview a reload waits on has answered — or failed, its error said
  // where every preview's is. Read through a ref: the answer is acted on once,
  // with the options as they are then.
  const confirmOrLoadRef = useRef(confirmOrLoad);
  useEffect(() => {
    confirmOrLoadRef.current = confirmOrLoad;
  });
  const answeredPlan = previewMutation.data?.plan;
  const previewPending = previewMutation.loading || previewMutation.requestId !== null;
  useEffect(() => {
    if (!reloadAwaitingPlan) return;
    if (answeredPlan) {
      setReloadAwaitingPlan(false);
      confirmOrLoadRef.current(answeredPlan);
    } else if (!previewPending) {
      setReloadAwaitingPlan(false);
    }
  }, [reloadAwaitingPlan, answeredPlan, previewPending]);

  const plan = previewMutation.data?.plan;
  const planMasks = maybeMasks(plan?.removals);
  const reportMasks = maybeMasks(loadReport?.alignment.removals);
  const planOrg = plan
    ? orgDisplayName(
        orgs.find((o) => o.id === plan.orgId),
        plan.orgId,
      )
    : '';
  const planAdminText = plan
    ? objectAdminText(t, planOrg, excludedAdminSteps(plan.excludedObjects))
    : '';
  const reportAdminText = loadReport
    ? objectAdminText(
        t,
        orgDisplayName(
          orgs.find((o) => o.id === loadReport.orgId),
          loadReport.orgId,
        ),
        excludedAdminSteps(loadReport.alignment.excludedObjects),
      )
    : '';
  const planColumns = plan
    ? [
        { key: 'objectApiName', header: t('frozen.control.object'), sortable: true },
        { key: 'fromFiles', header: t('frozen.preview.fromFiles'), align: 'right' as const },
        { key: 'toInsert', header: t('frozen.preview.toInsert'), align: 'right' as const },
        { key: 'reusedByKeys', header: t('frozen.preview.reusedByKeys'), align: 'right' as const },
        {
          key: 'reusedFromCatalog',
          header: t('frozen.preview.reusedFromCatalog'),
          align: 'right' as const,
        },
        {
          key: 'fieldsDropped',
          header: t('frozen.preview.fieldsDropped'),
          align: 'right' as const,
        },
        {
          key: 'picklistsRewritten',
          header: t('frozen.preview.picklistsRewritten'),
          align: 'right' as const,
        },
        // Said only when some are: most datasets send every record they hold.
        ...(plan.perObject.some((o) => o.notSent > 0)
          ? [{ key: 'notSent', header: t('frozen.preview.notSent'), align: 'right' as const }]
          : []),
        ...(plan.mode.reload
          ? [
              { key: 'toPurge', header: t('frozen.preview.toPurge'), align: 'right' as const },
              {
                key: 'toDeactivate',
                header: t('frozen.preview.toDeactivate'),
                align: 'right' as const,
              },
            ]
          : []),
      ]
    : [];

  const latestProgress = progress.length > 0 ? progress[progress.length - 1] : null;

  const removalRows = (loadReport?.alignment.removals ?? []).map((r) => ({
    key: `${r.objectApiName}.${r.field}`,
    field: `${r.objectApiName}.${r.field}`,
    reason: t(REMOVED_WHY_KEYS[r.reason]),
    affectedRecords: r.affectedRecords,
  }));

  const placeholderRows = (loadReport?.placeholders ?? []).map((p) => ({
    key: `${p.objectApiName}.${p.field}`,
    field: `${p.objectApiName}.${p.field}`,
    placeholder: `${p.placeholderObjectApiName} — ${p.placeholderName}`,
    affectedRecords: p.affectedRecords,
  }));

  const skippedRows = (loadReport?.perObject ?? []).flatMap((o) =>
    o.skippedDuplicates.map((s) => ({
      key: `${o.objectApiName}:${s.referenceId}`,
      object: o.objectApiName,
      referenceId: s.referenceId,
      errors: s.errors.map((error) => noteText(error)).join(semicolon()),
    })),
  );

  // Why the failed records failed: the count said how many, and nothing why.
  const failureRows = reasonRows(failureReasons(loadReport?.perObject ?? []), noteText);

  // The records the target refused on fields it named and took once written
  // again without them, with the value their picklist rule declares, or in
  // another form that reaches no one: per object and field, what refused it, in what words, and how many.
  const withoutFieldRows = (loadReport?.perObject ?? []).flatMap((o) =>
    (o.writtenWithoutFields?.fields ?? []).map((f) => ({
      key: [o.objectApiName, f.field, f.reason, f.replacedWith, f.firstOf].join('\u0000'),
      field: `${o.objectApiName}.${f.field}`,
      refusedBy: t(REFUSED_BY_KEYS[f.refusedBy]),
      written: f.otherForm
        ? t('frozen.report.writtenWithoutFields.otherForm')
        : f.replacedWith === undefined
          ? t('frozen.report.writtenWithoutFields.leftOut')
          : t(
              f.firstOf === undefined
                ? 'frozen.report.writtenWithoutFields.replacedWith'
                : f.firstOf === 'record-type'
                  ? 'runResults.writtenWithoutFields.withFirstOfType'
                  : 'runResults.writtenWithoutFields.withFirstOfList',
              { value: f.replacedWith },
            ),
      reason: f.reason,
      rows: f.rows,
    })),
  );

  // The objects whose records the target refused for a lock went again.
  const lockSentObjects = (loadReport?.perObject ?? []).filter(
    (o) => (o.sentAgainForALock?.rows ?? 0) > 0,
  );
  // And those of its updates and of its purge's deletes, per object: the
  // writer's log alone said them, and a load whose pass 2 or purge met the
  // lock read as one that never met it.
  const lockSentWrites = (loadReport?.sentAgainForALock ?? []).filter((e) => e.rows > 0);

  // What a reload purged of the loads before it, what it left in place, and
  // why the target kept what it would not let go. Shown nowhere, a reload
  // whose only errors were in its purge read "Completed with errors" over a
  // report that named none.
  const purgeRows = loadReport ? purgedRows(loadReport.purge) : [];
  const purgeFailureRows = reasonRows(
    purgeFailureReasons(loadReport?.purge.failures ?? []),
    noteText,
  );
  const purgeAlreadyGone = Object.entries(loadReport?.purge.alreadyGone ?? {});
  const leftUnrecorded = Object.entries(loadReport?.purge.leftUnrecorded ?? {});
  // Never sent to be deleted, the platform deleting none of them: refused,
  // they ended every reload with errors.
  const keptByThePlatform = Object.entries(loadReport?.purge.keptByThePlatform ?? {});
  // Kept beside what the reload inserts: each reload leaves one more copy of them.
  const keptUnderDeactivated = Object.entries(loadReport?.purge.keptUnderDeactivated ?? {});
  // What the purge's deletes took along that the loads did not write: a
  // contact a trigger made with an account of a load went with it unsaid.
  const purgeCameAlong = Object.entries(loadReport?.purge.cameAlong ?? {});

  // The links the load owed after its inserts and did not make, and what
  // each cost: a lookup left empty on a record it wrote — or nothing more
  // than the record holding it, which it did not write. Counted nowhere, a
  // load whose only errors were there read "Completed with errors" over a
  // report that named none.
  const unresolved = loadReport ? unresolvedLinks(loadReport) : [];
  const leftEmptyRows = unresolved
    .filter((link) => link.cause !== 'record-not-loaded')
    .map((link) => ({
      key: `${link.objectApiName}\u0000${link.field}\u0000${link.cause}\u0000${link.message}`,
      object: link.objectApiName,
      field: link.field,
      why:
        link.cause === 'target-not-loaded'
          ? t('frozen.report.unresolved.targetNotLoaded')
          : link.message,
      count: link.count,
    }));
  const lostWithTheirRecord = unresolved.filter((link) => link.cause === 'record-not-loaded');
  /** Of the records left out, but for the relations of emails whose address their email does not hold, which nothing writes. */
  const writtenByThePlatform = (loadReport?.leftToThePlatform ?? []).filter(
    (left) => left.untied !== 'address' && !isOfACalendar(left),
  );
  const calendarLeftOut = (loadReport?.leftToThePlatform ?? []).filter(isOfACalendar);

  const reasonColumns = [
    { key: 'object', header: t('frozen.control.object'), sortable: true },
    {
      key: 'statusCode',
      header: t('frozen.report.statusCode'),
      render: (row: Record<string, unknown>) =>
        row.statusCode ? <code className="font-mono">{String(row.statusCode)}</code> : '—',
    },
    {
      key: 'message',
      header: t('frozen.report.reason'),
      render: (row: Record<string, unknown>) => {
        const hint = row.hint as ErrorHint | null;
        return (
          <div className="flex flex-col gap-1">
            <span className="wrap-break-word">{String(row.message)}</span>
            {hint && <ErrorExplanation hint={hint} />}
          </div>
        );
      },
    },
    {
      key: 'count',
      header: t('frozen.report.affected'),
      align: 'right' as const,
    },
  ];

  return (
    <div className="flex flex-col gap-4" data-testid="frozen-load-tab">
      {lastError && !refusalOnCard && (
        <ErrorBanner message={lastError.message} code={lastError.code} data-testid="frozen-error" />
      )}

      {/* What the dataset was frozen from, known by its alias alone once this
          machine no longer holds that org — or, with no alias, said in words
          with its id second —, and where the load writes. */}
      {status?.manifest && sourceOrgId && (
        <PartSuspense fallback={null}>
          <LazyOrgRibbon
            kind="load"
            source={ribbonOrg(orgs, sourceOrgId, status.manifest.source.orgAlias)}
            target={ribbonOrg(orgs, effectiveTarget)}
          />
        </PartSuspense>
      )}

      {/* ── Safety checks ─────────────────────────────────────────────── */}
      <Card className="border border-subtle bg-surface-1">
        <CardBody className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-text-primary">{t('frozen.guards.title')}</h2>
          <div className="flex flex-wrap gap-2" data-testid="frozen-guards">
            <Badge variant="info">
              <ShieldCheck className="w-3 h-3 mr-1" />
              {t('frozen.guards.sandboxOnly')}
            </Badge>
            {/* The orgs the configuration adds to those every load refuses: "0
                protected orgs" read as a protection that was off. */}
            <Badge variant={protectedOrgs > 0 ? 'success' : 'default'}>
              {protectedOrgs > 0
                ? t('frozen.guards.protectedEnvs', {
                    count: protectedOrgs,
                    formatted: formatNumber(protectedOrgs),
                  })
                : t('frozen.guards.protectedNone')}
            </Badge>
            <Badge variant={status?.mockDetectionConfigured ? 'success' : 'warning'}>
              {status?.mockDetectionConfigured
                ? t('frozen.guards.mocksConfigured')
                : t('frozen.guards.mocksNotConfigured')}
            </Badge>
          </div>
        </CardBody>
      </Card>

      {/* ── Target + options ──────────────────────────────────────────── */}
      {/* The target, then the options in two blocks: how the load runs, and
          what it is to accept of the target, which a refusal names. The
          seven boxes stood in one flat list, the consents among the rest. */}
      <Card className="border border-subtle bg-surface-1">
        <CardBody className="flex flex-col gap-3">
          <div className="flex flex-col gap-1 sm:max-w-sm">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-text-secondary">{t('frozen.load.targetOrg')}</span>
              <OrgDropdown
                value={effectiveTarget}
                onChange={(orgId) => {
                  dismissRefusal();
                  setTargetOrgId(orgId);
                }}
                orgs={orgsToPick(orgs, effectiveTarget)}
                ariaLabel={t('frozen.load.targetOrg')}
                testId="frozen-load-target"
                // The dataset's source is listed, not offered: a load never goes back into it.
                {...(sourceOrgId
                  ? { unavailable: { orgId: sourceOrgId, note: t('frozen.load.sourceNote') } }
                  : {})}
              />
            </label>
            {noTarget && (
              <p
                id={ids.pickTarget}
                className="text-[11px] text-text-secondary"
                data-testid="frozen-load-pick-target"
              >
                {targetIsSource
                  ? t('frozen.load.targetIsSource', { org: targetName })
                  : t('frozen.load.pickTarget')}
              </p>
            )}
          </div>
          <fieldset className={optionBlockClass} data-testid="frozen-load-run-options">
            <legend className={optionLegendClass}>{t('frozen.load.runOptions')}</legend>
            {/* What each box changes, under it: Reload deleted from the target
                with nothing said, and "1 folder" named no unit anyone knew. */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
              <div className="flex flex-col gap-0.5">
                <label className="flex items-center gap-2 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={pilot}
                    onChange={(e) => setPilot(e.target.checked)}
                    aria-describedby={ids.pilotHint}
                    data-testid="frozen-load-pilot"
                  />
                  {t('frozen.load.pilot')}
                </label>
                <p
                  id={ids.pilotHint}
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-load-pilot-hint"
                >
                  {t('frozen.load.pilotHint')}
                </p>
              </div>
              <div className="flex flex-col gap-0.5">
                <label className="flex items-center gap-2 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={reload}
                    onChange={(e) => setReload(e.target.checked)}
                    aria-describedby={ids.reloadHint}
                    data-testid="frozen-load-reload"
                  />
                  {t('frozen.load.reload')}
                </label>
                <p
                  id={ids.reloadHint}
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-load-reload-hint"
                >
                  {t('frozen.load.reloadHint')}
                </p>
              </div>
            </div>
            {encryptedUnchecked && (
              <div className="flex flex-col gap-1">
                <label className="flex items-center gap-2 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={writeEncrypted}
                    onChange={(e) => setWriteEncrypted(e.target.checked)}
                    aria-describedby="frozen-load-write-encrypted-hint"
                    data-testid="frozen-load-write-encrypted"
                  />
                  {t('frozen.load.writeEncrypted')}
                </label>
                <p
                  id="frozen-load-write-encrypted-hint"
                  className="text-[11px] text-text-secondary"
                >
                  {t('frozen.load.writeEncryptedHint')}
                </p>
              </div>
            )}
            {/* The load's gate reads what the target runs as it starts: the box
                says what muting does, the report what it did. It names the
                target, so it waits for one. */}
            {effectiveTarget !== '' && (
              <AutomationMuteBox
                offer="atStart"
                orgId={effectiveTarget}
                checked={muteAutomation}
                onChange={setMuteAutomation}
                org={targetName}
                testId="frozen-load-mute"
              />
            )}
            {/* A load asks nothing of its own: Simulate says the cost. */}
            <CheckpointFirstOption
              checked={checkpointFirst}
              onChange={setCheckpointFirst}
              orgId={effectiveTarget}
              costSaid="preview"
              testId="frozen-load-checkpoint-first"
            />
          </fieldset>
          {/* What the load is to accept of the target, each never ticked
              unasked: unticked, a load is refused where the target would do
              it, nothing written, and the refusal names the box. They name
              the target, so they wait for one, and are never folded away. */}
          {effectiveTarget !== '' && (
            <fieldset className={optionBlockClass} data-testid="frozen-load-consents">
              <legend className={optionLegendClass}>{t('frozen.load.consents')}</legend>
              {/* Its own box: an org on All email, or one that would not say,
                  sends what fires as the load writes, and the mute's box never
                  lets it. Unticked, the load reads the org as it starts and is
                  refused where it would, nothing written; Simulate says which. */}
              <label className="flex items-start gap-2 text-[11px] text-text-primary">
                <input
                  type="checkbox"
                  checked={acceptEmails}
                  onChange={(event) => setAcceptEmails(event.target.checked)}
                  data-testid="frozen-load-accept-emails"
                />
                <span>{t('frozen.load.acceptEmails', { org: targetName })}</span>
              </label>
              {/* What the target runs as the load inserts and updates, flows that
                  send nothing among it: unticked, a load where something runs is
                  refused before it writes, nothing written; Simulate names it. A
                  load asked nothing of it, and a flow that deleted each record
                  the second it went in ran unasked. */}
              <label className="flex items-start gap-2 text-[11px] text-text-primary">
                <input
                  type="checkbox"
                  checked={acceptAutomation}
                  onChange={(event) => setAcceptAutomation(event.target.checked)}
                  data-testid="frozen-load-accept-automation"
                />
                <span>{t('frozen.load.acceptAutomation', { org: targetName })}</span>
              </label>
            </fieldset>
          )}
          {/* The check that writes nothing first, then the write, as Forge
              orders Simulate and its run. */}
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<Eye className="w-3 h-3" />}
              loading={previewMutation.loading && !reloadAwaitingPlan}
              disabled={noTarget || !status?.manifest || loadMutation.loading || reloadAwaitingPlan}
              focusableWhenDisabled
              aria-describedby={noTarget ? ids.pickTarget : undefined}
              onClick={() => {
                dismissRefusal();
                previewMutation.mutate(loadOptions());
              }}
              data-testid="frozen-load-preview"
            >
              {t('frozen.load.preview')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={purges ? <RotateCw className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              loading={loadMutation.loading || reloadAwaitingPlan}
              disabled={noTarget || !status?.manifest}
              focusableWhenDisabled
              aria-describedby={noTarget ? ids.pickTarget : undefined}
              onClick={handleRun}
              data-testid="frozen-load-run"
            >
              {pilot
                ? t('frozen.load.runPilot')
                : purges
                  ? t('frozen.load.runReload')
                  : t('frozen.load.run')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={verifyMutation.loading}
              disabled={!effectiveTarget || !loadedIntoTarget}
              focusableWhenDisabled
              aria-describedby={noLoadIntoTarget ? 'frozen-verify-no-load' : undefined}
              onClick={() => verifyMutation.mutate({ targetOrgId: effectiveTarget })}
              data-testid="frozen-verify-run"
            >
              {t('frozen.verify.run')}
            </Button>
            {loadMutation.loading && loadRequestId && (
              <Button
                variant="danger"
                size="sm"
                icon={<Square className="w-3 h-3" />}
                disabled={cancelRequested}
                focusableWhenDisabled
                onClick={cancelLoad}
                data-testid="frozen-load-cancel"
              >
                {t('common.stopRun')}
              </Button>
            )}
          </div>
          {/* Typed, as a removal of a load's records is: the purge deletes the
              same kind of records, children before parents. */}
          <DangerConfirm
            open={reloadPurge !== null}
            onClose={() => setReloadPurge(null)}
            onConfirm={() => {
              setReloadPurge(null);
              handleLoad({
                ...reloadSweep.asked,
                ...(reloadSweep.sweep && reloadIncludeChanged ? { includeChanged: true } : {}),
              });
            }}
            title={t('frozen.load.reloadConfirm.title', { org: targetName })}
            description={t('frozen.load.reloadConfirm.description', {
              count: reloadPurge?.deleted ?? 0,
              org: targetName,
            })}
            confirmText={targetName}
            {...(reloadSweepHeld !== undefined ? { held: reloadSweepHeld } : {})}
          >
            {(reloadPurge?.deactivated ?? 0) > 0 && (
              <p
                className="text-xs text-text-secondary"
                data-testid="frozen-reload-confirm-deactivate"
              >
                {t('frozen.load.reloadConfirm.deactivate', {
                  count: reloadPurge?.deactivated ?? 0,
                })}
              </p>
            )}
            {/* What the purge fires, before the org's name is typed, with the box
                that mutes it: the one beside Load, which the load is sent with. */}
            {reloadPurge !== null && targetRecords !== undefined && (
              <FrozenRemovalAutomation
                orgId={targetRecords.orgId}
                loadedAt={targetRecords.loadedAt}
                org={targetName}
                sweptObjects={reloadSweptObjects}
                reload
                mute={{ checked: muteAutomation, onChange: setMuteAutomation }}
                onRead={setReloadAutomationRead}
              />
            )}
            {/* Never ticked unasked: a sweep deletes records no load wrote. */}
            {reloadPurge !== null && targetRecords !== undefined && (
              <label className="flex items-center gap-2 mt-1 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={reloadSweep.sweep}
                  onChange={(e) => setReloadSweep(e.target.checked)}
                  data-testid="frozen-reload-sweep-toggle"
                />
                {t('frozen.load.reloadConfirm.sweep')}
              </label>
            )}
            {/* The removal's box, for what the sweep finds changed since the
                load it sweeps: unticked, that is kept, and said. */}
            {reloadPurge !== null && targetRecords !== undefined && reloadSweep.sweep && (
              <label className="flex items-center gap-2 mt-1 cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={reloadIncludeChanged}
                  onChange={(e) => setReloadIncludeChanged(e.target.checked)}
                  data-testid="frozen-reload-include-changed"
                />
                {t('frozen.load.reloadConfirm.includeChanged')}
              </label>
            )}
            {reloadPurge !== null && targetRecords !== undefined && reloadSweep.sweep && (
              <FrozenReloadSweep
                orgId={targetRecords.orgId}
                loadedAt={targetRecords.loadedAt}
                org={targetName}
                ticks={reloadSweep.ticks}
                onTicksChange={reloadSweep.setTicks}
                onListings={setReloadSweepListings}
              />
            )}
          </DangerConfirm>
          {noLoadIntoTarget && (
            <p
              id="frozen-verify-no-load"
              className="text-[11px] text-text-secondary"
              data-testid="frozen-verify-no-load"
            >
              {t('frozen.verify.noLoad', { org: targetName })}
            </p>
          )}
          {loadMutation.loading && cancelRequested && (
            <p
              className="text-[11px] text-text-secondary"
              role="status"
              data-testid="frozen-load-stopping"
            >
              {t('frozen.load.stopping')}
            </p>
          )}
          {loadMutation.error && (
            <ErrorBanner message={loadMutation.error} code={loadMutation.errorCode} />
          )}
          <RewindBeforeRun
            checkpoint={loadReport ? undefined : checkpointAfterError}
            orgId={effectiveTarget}
            beside="load"
            compact
            testId="frozen-load-error-checkpoint"
          />
          {!loadReport && (
            <MutedAutomationResult
              muted={mutedAfterError}
              org={targetName}
              testId="frozen-load-error-muted"
            />
          )}
          {!loadReport && sweepsAfterError.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="frozen-load-error-sweeps">
              <span className="text-xs font-medium text-text-primary">
                {t('frozen.load.sweptBeforeEnd')}
              </span>
              <ReloadSweeps
                sweeps={sweepsAfterError}
                org={targetName}
                testId="frozen-load-error-sweeps-list"
              />
            </div>
          )}
          {!loadReport && (
            <WrittenBeforeStop
              written={writtenAfterError}
              title={t('frozen.load.writtenBeforeEnd')}
              run="load"
              testId="frozen-load-error-written"
            />
          )}
          {!loadReport && lockResentAfterError.length > 0 && (
            <div
              className="flex flex-col gap-1"
              data-testid="frozen-load-error-sent-again-for-a-lock"
            >
              <span className="text-xs font-medium text-text-primary">
                {t('frozen.load.sentAgainBeforeEnd')}
              </span>
              <ul className="flex flex-col gap-0.5">
                {lockResentAfterError.map((e) => (
                  <li
                    key={`${e.write}-${e.objectApiName}`}
                    className="text-[11px] text-text-secondary"
                  >
                    <span className="font-medium text-text-primary">{e.objectApiName}</span>
                    <SentAgainForALockLine
                      entry={e}
                      leadKey={LOCK_RESENT_LEAD[e.write]}
                      testId={`frozen-load-error-sentAgainForALock-${e.write}-${e.objectApiName}`}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!loadReport && (
            <SmallerCallsList
              entries={smallerCallsAfterError}
              testId="frozen-load-error-smaller-calls"
            />
          )}
          {verifyMutation.error && (
            <ErrorBanner message={verifyMutation.error} code={verifyMutation.errorCode} />
          )}
        </CardBody>
      </Card>

      {/* ── What the load would do, nothing written ───────────────────── */}
      {plan && (
        <Card className="border border-subtle bg-surface-1">
          <CardBody>
            <div className="flex flex-col gap-2" data-testid="frozen-preview">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-text-primary">
                  {t('frozen.preview.title', { org: planOrg })}
                </h2>
                {plan.mode.pilot && <Badge variant="info">{t('frozen.load.pilot')}</Badge>}
                {plan.mode.reload && <Badge variant="info">{t('frozen.load.reload')}</Badge>}
              </div>
              <p className="text-[11px] text-text-secondary">{t('frozen.preview.hint')}</p>
              {plan.checkpoint && (
                <CheckpointFirstEstimate
                  estimate={plan.checkpoint}
                  lead={t('runResults.checkpoint.estimate.preview')}
                  testId="frozen-preview-checkpoint"
                  className="text-[11px] text-text-primary"
                />
              )}
              {plan.automation && (
                <FrozenLoadAutomation
                  automation={plan.automation}
                  org={planOrg}
                  testId="frozen-preview-automation"
                />
              )}
              {plan.emails && (
                <FrozenLoadEmails
                  emails={plan.emails}
                  org={planOrg}
                  testId="frozen-preview-emails"
                />
              )}
              {plan.apiRequests && (
                <p
                  className={`text-[11px] ${
                    plan.apiRequests.verdict === 'fits'
                      ? 'text-text-primary'
                      : 'text-status-warning'
                  }`}
                  data-testid="frozen-preview-api-requests"
                >
                  {plan.apiRequests.verdict === 'unread'
                    ? t('frozen.preview.apiRequests.unread', {
                        org: planOrg,
                        estimate: formatNumber(plan.apiRequests.estimate),
                        reason: plan.apiRequests.unread ?? '',
                      })
                    : t(`frozen.preview.apiRequests.${plan.apiRequests.verdict}`, {
                        org: planOrg,
                        estimate: formatNumber(plan.apiRequests.estimate),
                        remaining: formatNumber(plan.apiRequests.remaining ?? 0),
                        max: formatNumber(plan.apiRequests.max ?? 0),
                      })}
                </p>
              )}
              {plan.storage && (
                <p
                  className={`text-[11px] ${
                    plan.storage.refusal ? 'text-status-warning' : 'text-text-primary'
                  }`}
                  data-testid="frozen-preview-storage"
                >
                  {t(`frozen.preview.storage.${plan.storage.refusal ? 'exceeds' : 'fits'}`, {
                    org: planOrg,
                    estimate: roundedUpMegabytes(plan.storage.estimateMB),
                    remaining: formatNumber(plan.storage.remainingMB),
                    max: formatNumber(plan.storage.maxMB),
                  })}
                  {plan.storage.freedMB !== undefined &&
                    ` ${t('frozen.preview.storage.freed', {
                      freed: roundedUpMegabytes(plan.storage.freedMB),
                    })}`}
                  {/* What the gate took off what the target says it has left, as it says it. */}
                  {storageCountedWords(plan.storage, t, roundedUpMegabytes)}
                  {/* A pilot, held to its root folder, has no pilot for a way out. */}
                  {plan.storage.refusal &&
                    ` ${t(
                      plan.storage.pilot === true
                        ? 'frozen.refusal.storageExceeded.actionPilot'
                        : 'frozen.refusal.storageExceeded.action',
                      { org: planOrg },
                    )}`}
                </p>
              )}
              {plan.mode.reload && !plan.mode.pilot && (
                <p className="text-[11px] text-text-secondary" data-testid="frozen-preview-reload">
                  {t('frozen.preview.earlierLoads', { count: plan.earlierLoads })}
                </p>
              )}
              <DataTable
                columns={planColumns}
                data={plan.perObject.map((o) => ({ ...o }))}
                keyExtractor={(row) => String(row.objectApiName)}
              />
              {plan.excludedObjects.length > 0 && (
                <div data-testid="frozen-preview-excluded">
                  <p className="text-[11px] text-text-secondary">
                    {t('frozen.report.excludedObjects')}
                  </p>
                  <ul className="flex flex-col gap-0.5">
                    {plan.excludedObjects.map((o) => (
                      <li key={o.objectApiName} className="text-[11px] text-text-secondary">
                        {excludedReasonOf(o, t)}
                      </li>
                    ))}
                  </ul>
                  {planAdminText !== '' && (
                    <AdminCopy text={planAdminText} testId="frozen-preview-admin-copy" />
                  )}
                </div>
              )}
              <FrozenPicklistValues rewritten={plan.picklistValuesRewritten ?? []} planned />
              {planMasks !== '' && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-preview-may-hold-masks"
                >
                  {t('frozen.load.mayHoldMasks', { fields: planMasks })}
                </p>
              )}
              {(plan.heldForExcludedParents?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-preview-held-for-excluded"
                >
                  {t('frozen.preview.heldForExcludedParents', {
                    objects: (plan.heldForExcludedParents ?? [])
                      .map((held) => `${held.objectApiName} (${formatNumber(held.count)})`)
                      .join(', '),
                  })}
                </p>
              )}
              {(plan.quotesLeftUnsynced?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-preview-quotes-left-unsynced"
                >
                  {t('frozen.preview.quotesLeftUnsynced', {
                    objects: (plan.quotesLeftUnsynced ?? [])
                      .map((left) => `${left.objectApiName} (${formatNumber(left.count)})`)
                      .join(', '),
                  })}
                </p>
              )}
              {/* A key field the rules cleared and no default fills: the
                  record is never looked up, and goes in beside the one the
                  target holds. */}
              {(plan.keysLeftEmpty?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-preview-keys-left-empty"
                >
                  {t('frozen.preview.keysLeftEmpty', {
                    objects: (plan.keysLeftEmpty ?? [])
                      .map(
                        (left) =>
                          `${left.objectApiName} (${withColon(formatNumber(left.count))} ${left.fields.join(', ')})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              {/* Records sharing a key the target holds fewer of: each record it
                  holds is reused once, and the rest go in beside it. */}
              {(plan.keysShared?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-preview-keys-shared"
                >
                  {t('frozen.preview.keysShared', {
                    objects: (plan.keysShared ?? [])
                      .map(
                        (shared) =>
                          `${shared.objectApiName} (${formatNumber(shared.inserted)} / ${formatNumber(shared.count)})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              <FrozenPricesStoodForLines prices={plan.pricesStoodFor} when="preview" />
              {/* The role of the contact an opportunity goes in with, a
                  contact's direct relation, an email's task: the platform
                  writes each with the record it goes with, and the load
                  links it once that one is in. Counted to insert, the
                  preview said one record more than the load wrote. */}
              {plan.perObject.some((o) => (o.writtenByThePlatform ?? 0) > 0) && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-preview-written-by-platform"
                >
                  {t('frozen.preview.writtenByThePlatform', {
                    objects: plan.perObject
                      .filter((o) => (o.writtenByThePlatform ?? 0) > 0)
                      .map(
                        (o) => `${o.objectApiName} (${formatNumber(o.writtenByThePlatform ?? 0)})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              {plan.perObject.map((o) => (
                <React.Fragment key={o.objectApiName}>
                  <ForgeDirectRelations
                    said={
                      o.relationsToGive && {
                        records: o.writtenByThePlatform ?? 0,
                        given: 0,
                        wouldGive: o.relationsToGive,
                      }
                    }
                  />
                  <EmailRelationsUntied
                    count={o.emailRelationsWithoutAddress}
                    missing="address"
                    testId="frozen-preview-email-relations-without-address"
                    className="text-[11px] text-text-secondary"
                  />
                  <EmailRelationsUntied
                    count={o.emailRelationsTiedToNobody}
                    testId="frozen-preview-email-relations-tied-to-nobody"
                    className="text-[11px] text-text-secondary"
                  />
                </React.Fragment>
              ))}
              {plan.perObject.map((o) => (
                <ListPricesLeftOutLine
                  key={o.objectApiName}
                  lines={o.listPricesLeftOut}
                  prices={o.pricesAtStandard}
                  testId="frozen-preview-list-prices"
                  className="text-[11px] text-text-secondary"
                />
              ))}
              {plan.placeholders.length > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-preview-placeholders"
                >
                  {t('frozen.preview.placeholders', {
                    fields: plan.placeholders
                      .map(
                        (p) => `${p.objectApiName}.${p.field} (${formatNumber(p.affectedRecords)})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              <FrozenDeclaredDefaults
                defaults={plan.requiredDefaults}
                testId="frozen-preview-defaults"
              />
              {/* One value for every record of a unique field is refused from
                  the second record on: run on a client sandbox, the second
                  territory given the same default name was. */}
              {plan.requiredDefaults.some((d) => d.perRecord) && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-preview-defaults-per-record"
                >
                  {t('frozen.preview.defaultsPerRecord', {
                    fields: plan.requiredDefaults
                      .filter((d) => d.perRecord)
                      .map(
                        (d) =>
                          `${d.objectApiName}.${d.field}${d.example ? ` (“${d.example}”…)` : ''}`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              {plan.personContacts > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-preview-person-contacts"
                >
                  {t('frozen.preview.personContacts', { count: plan.personContacts })}
                </p>
              )}
              {plan.recordTypeIssues > 0 && (
                <p className="text-[11px] text-text-secondary">
                  {t('frozen.preview.recordTypeIssues', { count: plan.recordTypeIssues })}
                </p>
              )}
              {/* The type the target would give the records the load creates
                  without one — on Master at the extraction, or theirs dropped
                  —, as the describe of the user it writes as says. */}
              <RecordTypesGivenSection
                entries={plan.recordTypesGiven}
                stage="predicted"
                testId="frozen-preview-record-types"
              />
              {Object.keys(plan.leftUnrecorded ?? {}).length > 0 && (
                <p className="text-[11px] text-text-secondary">
                  {t('frozen.report.purge.leftUnrecorded', {
                    objects: Object.entries(plan.leftUnrecorded ?? {})
                      .map(
                        ([objectApiName, records]) => `${objectApiName} (${formatNumber(records)})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              {Object.keys(plan.keptByThePlatform ?? {}).length > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-preview-kept-by-platform"
                >
                  {t('frozen.report.purge.keptByThePlatform', {
                    objects: Object.entries(plan.keptByThePlatform ?? {})
                      .map(
                        ([objectApiName, records]) => `${objectApiName} (${formatNumber(records)})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              <FrozenKeptUnderDeactivated
                kept={plan.keptUnderDeactivated}
                others={plan.othersUnderKept}
                testId="frozen-preview-kept-under-deactivated"
              />
              {/* What a preview cannot evaluate, beside what it counts: run on
                  a client sandbox, three loads in a row were each refused by
                  the next validation rule of the accounts. */}
              {plan.validationRulesUnread && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-preview-rules-unread"
                >
                  {t('frozen.preview.validationRulesUnread', {
                    reason: plan.validationRulesUnread,
                  })}
                </p>
              )}
              {plan.perObject
                .filter((o) => (o.validationRules?.length ?? 0) > 0)
                .map((o) => (
                  <div
                    key={o.objectApiName}
                    data-testid={`frozen-preview-rules-${o.objectApiName}`}
                  >
                    <p className="text-[11px] text-status-warning">
                      {t('frozen.preview.validationRules', {
                        object: o.objectApiName,
                        count: o.validationRules?.length ?? 0,
                      })}
                    </p>
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {(o.validationRules ?? []).map((rule) => (
                        <li key={rule.name} className="text-[10px] text-text-secondary">
                          <code>{rule.name}</code>
                          {rule.field ? ` (${rule.field})` : ''}
                          {rule.message ? ` — ${rule.message}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              {/* Named, not listed: run on a large client sandbox, the preview
                  listed fourteen rules of one object, most of them guards no
                  insert meets. */}
              {plan.perObject
                .filter((o) => (o.validationRulesOnChange?.length ?? 0) > 0)
                .map((o) => (
                  <p
                    key={o.objectApiName}
                    className="text-[11px] text-text-secondary"
                    data-testid={`frozen-preview-rules-on-change-${o.objectApiName}`}
                  >
                    {t('frozen.preview.validationRulesOnChange', {
                      object: o.objectApiName,
                      count: o.validationRulesOnChange?.length ?? 0,
                      rules: (o.validationRulesOnChange ?? []).join(', '),
                      // The formula's own words, the same in every language.
                      functions: 'ISCHANGED, PRIORVALUE, NOT(ISNEW())',
                    })}
                  </p>
                ))}
              {/* The lookup filters of what it inserts, which only the write
                  meets: on the trap org, one refused six contacts a preview
                  had counted to insert, and nothing named it. */}
              {plan.perObject
                .filter((o) => (o.lookupFilters?.length ?? 0) > 0)
                .map((o) => (
                  <p
                    key={o.objectApiName}
                    className="text-[11px] text-status-warning"
                    data-testid={`frozen-preview-lookup-filters-${o.objectApiName}`}
                  >
                    {t('frozen.preview.lookupFilters', {
                      object: o.objectApiName,
                      fields: (o.lookupFilters ?? [])
                        .map(
                          (f) =>
                            `${f.field} → ${f.referenceTo.join(', ')} (${formatNumber(f.records)})`,
                        )
                        .join(', '),
                    })}
                  </p>
                ))}
              {/* A placeholder goes in with its name alone, and one refused
                  stops the load. */}
              {[
                ...new Map(
                  plan.placeholders
                    .filter((p) => (p.validationRules?.length ?? 0) > 0)
                    .map((p) => [p.placeholderObjectApiName, p.validationRules ?? []]),
                ),
              ].map(([objectApiName, rules]) => (
                <div
                  key={objectApiName}
                  data-testid={`frozen-preview-placeholder-rules-${objectApiName}`}
                >
                  <p className="text-[11px] text-status-warning">
                    {t('frozen.preview.placeholderValidationRules', {
                      object: objectApiName,
                      count: rules.length,
                    })}
                  </p>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {rules.map((rule) => (
                      <li key={rule.name} className="text-[10px] text-text-secondary">
                        <code>{rule.name}</code>
                        {rule.field ? ` (${rule.field})` : ''}
                        {rule.message ? ` — ${rule.message}` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </CardBody>
        </Card>
      )}

      {/* ── Last load into the selected target, and taking it back ────── */}
      <FrozenLoadRemoval
        records={targetCallRecords}
        shownOrgId={effectiveTarget}
        onAnswered={onRefetchStatus}
        busy={loadMutation.loading}
      />
      <FrozenLoadRemoval
        records={targetRecords}
        shownOrgId={effectiveTarget}
        onAnswered={onRefetchStatus}
        busy={loadMutation.loading}
        {...(loadReport ? { lastReport: loadReport } : {})}
        {...(refusalOnCard
          ? {
              reloadRefusal: {
                message: reloadRefused.message,
                ...(reloadRefused.leaves ? { leaves: reloadRefused.leaves } : {}),
                onDismiss: () => setLastError(null),
              },
            }
          : {})}
      />

      {/* ── Progress ──────────────────────────────────────────────────── */}
      {progress.length > 0 && (
        <Card className="border border-subtle bg-surface-1">
          <CardBody>
            <div className="flex flex-col gap-2" data-testid="frozen-load-progress">
              <div className="flex items-center justify-between">
                <h2
                  ref={loadingTitle}
                  tabIndex={-1}
                  className="text-sm font-semibold text-text-primary focus:outline-hidden"
                  data-testid="frozen-load-progress-title"
                >
                  {t('frozen.load.progress')}
                </h2>
                {latestProgress && (
                  <span className="text-[10px] text-text-secondary tabular-nums">
                    {formatPercent(latestProgress.progress)}
                  </span>
                )}
              </div>
              {latestProgress && (
                <div data-testid="frozen-load-progress-bar">
                  <ProgressBar
                    value={latestProgress.progress}
                    size="sm"
                    ariaLabel={t('frozen.load.progress')}
                    barClassName="bg-hue-cyan"
                  />
                </div>
              )}
              <ul className="flex flex-col gap-0.5 max-h-40 overflow-y-auto">
                {progress.slice(-20).map((event, index) => (
                  <li
                    key={index}
                    className="flex items-center gap-2 text-[11px] text-text-secondary"
                  >
                    <Badge variant={PROGRESS_VARIANTS[event.status]}>
                      {t(`frozen.loadPhase.${event.phase}`)}
                    </Badge>
                    <span className="min-w-0 break-words">
                      {event.objectName ? `${event.objectName} — ` : ''}
                      {operationText(t, event.message)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </CardBody>
        </Card>
      )}

      {/* ── Load report ───────────────────────────────────────────────── */}
      {loadReport && (
        <Card className="border border-subtle bg-surface-1">
          <CardBody>
            <div className="flex flex-col gap-3" data-testid="frozen-load-report">
              <div className="flex items-center gap-2">
                <h2
                  ref={reportHeading}
                  tabIndex={-1}
                  className="text-sm font-semibold text-text-primary focus:outline-hidden"
                  data-testid="frozen-load-report-title"
                >
                  {t('frozen.report.title')}
                </h2>
                <Badge variant={loadReport.status === 'completed' ? 'success' : 'warning'}>
                  {/* Partial for the verification chained after it, which found it short. */}
                  {loadReport.status === 'partial' && loadReport.verification !== undefined
                    ? t('frozen.report.status.verificationFailed')
                    : t(`frozen.report.status.${loadReport.status}`)}
                </Badge>
                <span className="text-[10px] text-text-secondary">
                  {formatEstimateSec(loadReport.durationMs / 1000)}
                </span>
              </div>
              {/* The report is of what the load did: the card above took of it since. */}
              {reportDeleted && (
                <p
                  className="text-xs text-text-primary"
                  role="status"
                  data-testid="frozen-load-report-deleted"
                >
                  {t(
                    reportDeleted === 'whole'
                      ? 'frozen.report.deletedSince'
                      : 'frozen.report.deletedPartSince',
                  )}
                </p>
              )}
              {/* What the load muted of the target's automation, when its box was ticked. */}
              <MutedAutomationResult
                muted={loadReport.mutedAutomation}
                org={orgDisplayName(
                  orgs.find((o) => o.id === loadReport.orgId),
                  loadReport.orgId,
                )}
                testId="frozen-load-report-muted"
              />
              <RewindBeforeRun
                checkpoint={loadReport.checkpoint}
                orgId={loadReport.orgId}
                beside="load"
                muted={loadReport.mutedAutomation !== undefined}
                testId="frozen-load-report-checkpoint"
              />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <KPICard
                  icon="database"
                  label={t('frozen.report.inserted')}
                  value={sumPerObject(loadReport, (o) => o.inserted)}
                  variant="success"
                />
                <KPICard
                  icon="history"
                  label={t('frozen.report.reused')}
                  value={sumPerObject(loadReport, (o) => o.reused)}
                />
                <KPICard
                  icon="debug-step-over"
                  label={t('frozen.report.skipped')}
                  value={sumPerObject(loadReport, (o) => o.skippedDuplicates.length)}
                  variant="warning"
                />
                <KPICard
                  icon="error"
                  label={t('frozen.report.failed')}
                  value={sumPerObject(loadReport, (o) => o.failed.length)}
                  variant={
                    sumPerObject(loadReport, (o) => o.failed.length) > 0 ? 'error' : 'default'
                  }
                />
              </div>

              {/* The type the target gave the records the load created
                  without one, read back from them, and what still ran of a
                  muted load named where it set another. */}
              <RecordTypesGivenSection
                entries={loadReport.recordTypesGiven}
                stage="written"
                stillRan={stillRanOf(loadReport.mutedAutomation)}
                testId="frozen-load-report-record-types"
              />

              {failureRows.length > 0 && (
                <div data-testid="frozen-report-failures">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.failedReasons')}
                  </span>
                  <DataTable
                    columns={reasonColumns}
                    data={failureRows}
                    keyExtractor={(row) => row.key as string}
                  />
                </div>
              )}

              {/* The relations of contacts with their own accounts: what the load gave those the
                  target made with a contact, and what a field it refused there ends with errors. */}
              {loadReport.perObject.map((o) => (
                <ForgeDirectRelations key={o.objectApiName} said={o.directRelations} leavesHeld />
              ))}
              {/* The tasks linked to those the target wrote with their email, and left without a
                  field of the dataset's: every one is in, so no count says what is missing. */}
              <LinkedWithoutLines
                left={loadReport.perObject.flatMap(({ objectApiName, linkedWithout = [] }) =>
                  linkedWithout.map((left) => ({ ...left, objectApiName })),
                )}
              />

              {/* The emails the target held that the load tied: what became of the tasks the
                  platform deleted or wrote then, one of which may end the load with errors. */}
              {loadReport.perObject.map(
                ({ objectApiName, emailsTiedLate }) =>
                  emailsTiedLate && (
                    <ul
                      key={objectApiName}
                      data-testid="frozen-report-emails-tied-late"
                      className={`text-xs ${emailsTiedLate.short ? 'text-status-warning' : 'text-text-secondary'}`}
                    >
                      {emailsTiedLate.notes.map((note) => (
                        <li key={note}>{`${withColon(objectApiName)} ${noteText(note)}`}</li>
                      ))}
                    </ul>
                  ),
              )}

              {loadReport.perObject.map((o) => (
                <ListPricesLeftOutLine
                  key={o.objectApiName}
                  lines={o.listPricesLeftOut}
                  prices={o.pricesAtStandard}
                  testId="frozen-report-list-prices"
                  className="text-[11px] text-text-secondary"
                />
              ))}

              {/* In the target, each without a value the dataset holds: which field, what refused it, and how many. */}
              {withoutFieldRows.length > 0 && (
                <div data-testid="frozen-report-written-without-fields">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.writtenWithoutFields.title')}
                  </span>
                  <p className="text-[11px] text-text-secondary">
                    {t('frozen.report.writtenWithoutFields.hint')}
                  </p>
                  <DataTable
                    columns={[
                      { key: 'field', header: t('frozen.report.field'), sortable: true },
                      {
                        key: 'refusedBy',
                        header: t('frozen.report.writtenWithoutFields.refusedBy'),
                      },
                      { key: 'written', header: t('frozen.report.writtenWithoutFields.written') },
                      { key: 'reason', header: t('frozen.report.reason') },
                      {
                        key: 'rows',
                        header: t('frozen.report.affected'),
                        align: 'right' as const,
                      },
                    ]}
                    data={withoutFieldRows}
                    keyExtractor={(row) => row.key}
                  />
                </div>
              )}

              {/* Per object, the records sent again once the target could not lock a record their
                  write needed — inserted, updated, or deleted by the purge — and what became of
                  them: the writer's log alone said it. */}
              {lockSentObjects.length + lockSentWrites.length > 0 && (
                <div data-testid="frozen-report-sent-again-for-a-lock">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.sentAgainForALock')}
                  </span>
                  <ul className="flex flex-col gap-0.5">
                    {lockSentObjects.map((o) => (
                      <li key={o.objectApiName} className="text-[11px] text-text-secondary">
                        <span className="font-medium text-text-primary">{o.objectApiName}</span>
                        <SentAgainForALockLine
                          entry={o.sentAgainForALock}
                          testId={`frozen-report-sentAgainForALock-${o.objectApiName}`}
                        />
                      </li>
                    ))}
                    {lockSentWrites.map((e) => (
                      <li
                        key={`${e.write}-${e.objectApiName}`}
                        className="text-[11px] text-text-secondary"
                      >
                        <span className="font-medium text-text-primary">{e.objectApiName}</span>
                        <SentAgainForALockLine
                          entry={e}
                          leadKey={LOCK_RESENT_LEAD[e.write]}
                          testId={`frozen-report-sentAgainForALock-${e.write}-${e.objectApiName}`}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* The calls a limit of the target's automation refused, sent again smaller. */}
              <SmallerCallsList
                entries={loadReport.smallerCalls}
                testId="frozen-report-smaller-calls"
              />

              {/* What someone set in its records while it went on: the load left it. */}
              <ValuesSetSince values={loadReport.valuesSetSince} testId="frozen-report-set-since" />

              {/* Each object the load did not send, and why: the target lacks it, or takes no insert of it. */}
              {loadReport.alignment.excludedObjects.length > 0 && (
                <div data-testid="frozen-report-excluded">
                  <p className="text-[11px] text-text-secondary">
                    {t('frozen.report.excludedObjects')}
                  </p>
                  <ul className="flex flex-col gap-0.5">
                    {loadReport.alignment.excludedObjects.map((o) => (
                      <li key={o.objectApiName} className="text-[11px] text-text-secondary">
                        {excludedReasonOf(o, t)}
                      </li>
                    ))}
                  </ul>
                  {reportAdminText !== '' && (
                    <AdminCopy text={reportAdminText} testId="frozen-report-admin-copy" />
                  )}
                </div>
              )}

              {/* A reload's purge of what earlier loads created: what went, what stayed, and why. */}
              {purgeRows.length +
                purgeFailureRows.length +
                purgeAlreadyGone.length +
                leftUnrecorded.length +
                keptByThePlatform.length +
                keptUnderDeactivated.length >
                0 && (
                <div className="flex flex-col gap-2" data-testid="frozen-report-purge">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.purge.title')}
                  </span>
                  {purgeRows.length > 0 && (
                    <DataTable
                      columns={[
                        { key: 'object', header: t('frozen.control.object'), sortable: true },
                        {
                          key: 'deleted',
                          header: t('frozen.report.purge.deleted'),
                          align: 'right' as const,
                        },
                        {
                          key: 'deactivated',
                          header: t('frozen.report.purge.deactivated'),
                          align: 'right' as const,
                        },
                      ]}
                      data={purgeRows}
                      keyExtractor={(row) => row.key as string}
                    />
                  )}
                  {purgeAlreadyGone.length > 0 && (
                    <p
                      className="text-[11px] text-text-secondary"
                      data-testid="frozen-report-purge-already-gone"
                    >
                      {t('frozen.report.purge.alreadyGone', {
                        objects: purgeAlreadyGone
                          .map(
                            ([objectApiName, records]) =>
                              `${objectApiName} (${formatNumber(records)})`,
                          )
                          .join(', '),
                      })}
                    </p>
                  )}
                  {leftUnrecorded.length > 0 && (
                    <p
                      className="text-[11px] text-text-secondary"
                      data-testid="frozen-report-purge-left"
                    >
                      {t('frozen.report.purge.leftUnrecorded', {
                        objects: leftUnrecorded
                          .map(
                            ([objectApiName, records]) =>
                              `${objectApiName} (${formatNumber(records)})`,
                          )
                          .join(', '),
                      })}
                    </p>
                  )}
                  {purgeCameAlong.length > 0 && (
                    <p
                      className="text-[11px] text-text-secondary"
                      data-testid="frozen-report-purge-came-along"
                    >
                      {t('frozen.report.purge.cameAlong', {
                        objects: purgeCameAlong
                          .map(
                            ([objectApiName, came]) =>
                              `${withColon(objectApiName)} ${formatNumber(came.count)} (${came.objects.join(', ')})`,
                          )
                          .join(', '),
                      })}
                    </p>
                  )}
                  {keptByThePlatform.length > 0 && (
                    <p
                      className="text-[11px] text-text-secondary"
                      data-testid="frozen-report-purge-kept"
                    >
                      {t('frozen.report.purge.keptByThePlatform', {
                        objects: keptByThePlatform
                          .map(
                            ([objectApiName, records]) =>
                              `${objectApiName} (${formatNumber(records)})`,
                          )
                          .join(', '),
                      })}
                    </p>
                  )}
                  <FrozenKeptUnderDeactivated
                    kept={loadReport?.purge.keptUnderDeactivated}
                    others={loadReport?.purge.othersUnderKept}
                    testId="frozen-report-purge-kept-under-deactivated"
                  />
                  {purgeFailureRows.length > 0 && (
                    <div data-testid="frozen-report-purge-failures">
                      <span className="text-xs font-medium text-text-primary">
                        {t('frozen.report.purge.failedReasons')}
                      </span>
                      <DataTable
                        columns={reasonColumns}
                        data={purgeFailureRows}
                        keyExtractor={(row) => row.key as string}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* What the sweep asked with the reload took for each load it
                  replaced, and what it left, as a removal's result says it. */}
              {(loadReport.sweeps ?? []).length > 0 && (
                <ReloadSweeps
                  sweeps={loadReport.sweeps ?? []}
                  org={targetName}
                  testId="frozen-report-sweeps"
                />
              )}

              {removalRows.length > 0 && (
                <div data-testid="frozen-report-removals">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.removals')}
                  </span>
                  {reportMasks !== '' && (
                    <p
                      className="text-[11px] text-status-warning"
                      data-testid="frozen-report-may-hold-masks"
                    >
                      {t('frozen.load.mayHoldMasks', { fields: reportMasks })}
                    </p>
                  )}
                  <DataTable
                    columns={[
                      { key: 'field', header: t('frozen.report.field'), sortable: true },
                      { key: 'reason', header: t('frozen.report.reason') },
                      {
                        key: 'affectedRecords',
                        header: t('frozen.report.affected'),
                        align: 'right' as const,
                      },
                    ]}
                    data={removalRows}
                    keyExtractor={(row) => row.key as string}
                  />
                </div>
              )}

              <FrozenPicklistValues
                rewritten={picklistValuesRewritten(loadReport.alignment.adjustments)}
              />
              <FrozenDeclaredDefaults
                defaults={loadReport.requiredDefaults}
                testId="frozen-report-defaults"
              />

              {placeholderRows.length > 0 && (
                <div data-testid="frozen-report-placeholders">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.placeholders')}
                  </span>
                  <DataTable
                    columns={[
                      { key: 'field', header: t('frozen.report.field'), sortable: true },
                      { key: 'placeholder', header: t('frozen.report.placeholder') },
                      {
                        key: 'affectedRecords',
                        header: t('frozen.report.affected'),
                        align: 'right' as const,
                      },
                    ]}
                    data={placeholderRows}
                    keyExtractor={(row) => row.key as string}
                  />
                </div>
              )}

              {skippedRows.length > 0 && (
                <div data-testid="frozen-report-skipped">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.skippedList')}
                  </span>
                  <DataTable
                    columns={[
                      { key: 'object', header: t('frozen.control.object'), sortable: true },
                      { key: 'referenceId', header: 'referenceId' },
                      { key: 'errors', header: t('frozen.report.errors') },
                    ]}
                    data={skippedRows}
                    keyExtractor={(row) => row.key as string}
                  />
                </div>
              )}

              <p className="text-[11px] text-text-secondary" data-testid="frozen-report-postload">
                {t('frozen.report.postLoad', {
                  pass2: loadReport.pass2.resolved,
                  pass2Unresolved: unresolvedCycleLookups(loadReport),
                  personContact: loadReport.personContact.restored,
                  personContactSent: loadReport.personContact.sent?.length ?? 0,
                  personContactUnresolved: loadReport.personContact.unresolved.length,
                })}
              </p>
              {/* Per object and lookup: what stays empty on the records the load wrote, and why. */}
              {unresolved.length > 0 && (
                <div className="flex flex-col gap-2" data-testid="frozen-report-unresolved">
                  <span className="text-xs font-medium text-text-primary">
                    {t('frozen.report.unresolved.title')}
                  </span>
                  {leftEmptyRows.length > 0 && (
                    <DataTable
                      columns={[
                        { key: 'object', header: t('frozen.control.object'), sortable: true },
                        { key: 'field', header: t('frozen.report.unresolved.lookup') },
                        { key: 'why', header: t('frozen.report.reason') },
                        {
                          key: 'count',
                          header: t('frozen.report.unresolved.leftEmpty'),
                          align: 'right' as const,
                        },
                      ]}
                      data={leftEmptyRows}
                      keyExtractor={(row) => row.key}
                    />
                  )}
                  {lostWithTheirRecord.length > 0 && (
                    <p
                      className="text-[11px] text-text-secondary"
                      data-testid="frozen-report-unresolved-lost"
                    >
                      {t('frozen.report.unresolved.lostWithTheirRecord', {
                        links: lostWithTheirRecord
                          .map(
                            (link) =>
                              `${link.objectApiName}.${link.field} (${formatNumber(link.count)})`,
                          )
                          .join(', '),
                      })}
                    </p>
                  )}
                </div>
              )}
              {/* Never sent, so neither inserted nor failed: said on their own. */}
              {writtenByThePlatform.length > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-report-left-to-the-platform"
                >
                  {t('frozen.report.leftToThePlatform', {
                    objects: writtenByThePlatform
                      .map((left) => `${left.objectApiName} (${formatNumber(left.count)})`)
                      .join(', '),
                  })}
                </p>
              )}
              {calendarLeftOut.length > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-report-calendar-left-out"
                >
                  {t('frozen.report.calendarLeftOut', {
                    objects: calendarLeftOut
                      .map((left) => `${left.objectApiName} (${formatNumber(left.count)})`)
                      .join(', '),
                  })}
                </p>
              )}
              {(loadReport.leftToThePlatform ?? []).map(({ untied, count }) =>
                untied ? (
                  <EmailRelationsUntied
                    key={untied}
                    count={count}
                    missing={untied}
                    testId="frozen-report-email-relations-untied"
                    className="text-[11px] text-text-secondary"
                  />
                ) : null,
              )}
              {/* Never sent either: a dataset extracted before feed items kept their type. */}
              {(loadReport.untypedFeedItems?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-report-untyped-feed-items"
                >
                  {t('frozen.report.untypedFeedItems', {
                    objects: (loadReport.untypedFeedItems ?? [])
                      .map((left) => `${left.objectApiName} (${formatNumber(left.count)})`)
                      .join(', '),
                  })}
                </p>
              )}
              {/* Never sent: what they cannot go in without, excludedObjects leaves out. */}
              {(loadReport.heldForExcludedParents?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-report-held-for-excluded"
                >
                  {t('frozen.report.heldForExcludedParents', {
                    objects: (loadReport.heldForExcludedParents ?? [])
                      .map((held) => `${held.objectApiName} (${formatNumber(held.count)})`)
                      .join(', '),
                  })}
                </p>
              )}
              {/* Written, but not synced with their quote: synced, they would have lost their products. */}
              {(loadReport.quotesLeftUnsynced?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-report-quotes-left-unsynced"
                >
                  {t('frozen.report.quotesLeftUnsynced', {
                    objects: (loadReport.quotesLeftUnsynced ?? [])
                      .map((left) => `${left.objectApiName} (${formatNumber(left.count)})`)
                      .join(', '),
                  })}
                </p>
              )}
              {/* Written beside what the target holds: their key was left empty, never looked up. */}
              {(loadReport.keysLeftEmpty?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-report-keys-left-empty"
                >
                  {t('frozen.report.keysLeftEmpty', {
                    objects: (loadReport.keysLeftEmpty ?? [])
                      .map(
                        (left) =>
                          `${left.objectApiName} (${withColon(formatNumber(left.count))} ${left.fields.join(', ')})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              {(loadReport.keysShared?.length ?? 0) > 0 && (
                <p
                  className="text-[11px] text-status-warning"
                  data-testid="frozen-report-keys-shared"
                >
                  {t('frozen.report.keysShared', {
                    objects: (loadReport.keysShared ?? [])
                      .map(
                        (shared) =>
                          `${shared.objectApiName} (${formatNumber(shared.inserted)} / ${formatNumber(shared.count)})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              <FrozenPricesStoodForLines prices={loadReport.pricesStoodFor} when="report" />
              {loadReport.statuses &&
                loadReport.statuses.restored + loadReport.statuses.refused.length > 0 && (
                  <div data-testid="frozen-report-statuses">
                    <p className="text-[11px] text-text-secondary">
                      {t('frozen.report.statuses', {
                        restored: loadReport.statuses.restored,
                        refused: loadReport.statuses.refused.length,
                      })}
                    </p>
                    <ul className="flex flex-col gap-0.5">
                      {loadReport.statuses.refused.map((r) => (
                        <li
                          key={`${r.objectApiName}-${r.referenceId}`}
                          className="text-[11px] text-status-error"
                        >
                          {r.objectApiName} {r.referenceId} → {withColon(r.status)}{' '}
                          {noteText(r.detail)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              {/* The target as the load filled it, kept before the testers
                  start: the org the report is of, whichever is picked now. */}
              <TakeCheckpointNow
                orgId={loadReport.orgId}
                wrote={loadWrote(loadReport) && reportDeleted !== 'whole'}
                testId="frozen-report-checkpoint-now"
              />
              {/* The load again from a terminal, and as a resource of sandforge.yaml. */}
              <FrozenAsCode
                key={loadReport.orgId}
                targetOrgId={loadReport.orgId}
                testId="frozen-load-as-code"
              />
            </div>
          </CardBody>
        </Card>
      )}

      {/* ── Post-load verdict ─────────────────────────────────────────── */}
      {verdict && verdictShown && (
        <Card className="border border-subtle bg-surface-1">
          <CardBody>
            <div className="flex flex-col gap-2" data-testid="frozen-verify-result">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-text-primary">
                  {t('frozen.verify.title')}
                </h2>
                <Badge variant={verdictShown.variant}>{t(verdictShown.label)}</Badge>
                <span className="text-[10px] text-text-secondary">
                  {t('frozen.verify.attempts', { count: verdict.attempts })}
                </span>
              </div>
              <DataTable
                columns={[
                  { key: 'name', header: t('frozen.control.check'), sortable: true },
                  {
                    key: 'passed',
                    header: t('frozen.control.result'),
                    // A check that was not made neither passed nor failed.
                    render: (row: Record<string, unknown>) =>
                      row.notChecked ? (
                        <Badge>{t('frozen.control.notChecked')}</Badge>
                      ) : (
                        <Badge variant={row.passed ? 'success' : 'error'}>
                          {row.passed ? t('frozen.control.pass') : t('frozen.control.fail')}
                        </Badge>
                      ),
                  },
                  { key: 'detail', header: t('frozen.control.detail') },
                ]}
                data={verdict.checks.map((c) => ({
                  name: c.name,
                  passed: c.passed,
                  notChecked: c.notChecked === true,
                  detail: noteText(c.detail),
                }))}
                keyExtractor={(row) => row.name as string}
              />
              {verdict.manifestNotWritten !== undefined && (
                <p
                  className="text-[11px] text-text-secondary"
                  data-testid="frozen-verify-manifest-not-written"
                >
                  {t('frozen.verify.manifestNotWritten', { reason: verdict.manifestNotWritten })}
                </p>
              )}
            </div>
          </CardBody>
        </Card>
      )}
    </div>
  );
};
