import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Square, Trash2 } from 'lucide-react';
import {
  ALIAS_PLACEHOLDER,
  aliasWordOf,
  backAfterRemoval,
  isDevelopmentOrg,
  orgDisplayName,
  sweepTakenObjects,
} from '@sandforge/shared';
import type {
  ForgeSweepListing,
  PayloadOf,
  RewoundMark,
  SeedRemovalResult,
  SeedRunDropped,
  SeedRunRemovalInfo,
} from '@sandforge/shared';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import { withColon } from '../../i18n/typography';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { useOrgStore } from '../../stores/useOrgStore';
import { useNoteRunDeletion } from '../../stores/useRunDeletionStore';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useOperationCancel } from '../../hooks/useOperationCancel';
import { useWorkFocus } from '../../hooks/useOutcomeFocus';
import { ActNotesPart } from '../../components/ui/ActNotesPart';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { RunIdsFile } from '../../components/ui/RunIdsFile';
import {
  ForgeRunRemovalMark,
  ForgeRunRemovalPlan,
  ForgeRunRemovalResult,
  removalConfirmLabel,
  tookAllItsRecords,
} from '../Forge/ForgeRunRemovalView';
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
  ProductionCall,
  RUN_REMOVAL_AUTOMATION_TIMEOUT_MS,
  RemovalCallSaid,
  RunJobsLeft,
  RunRemovalAutomation,
  SweepListCall,
  refusalKeyOf,
  type RemovalCallKeys,
  type RunRemovalAutomationAnswer,
} from '../Sync/SyncRunRemoval';
import { callHandWorkSaid } from './seedCallHandWork';

/**
 * How long a removal may keep the card waiting: Production Guard may wait on a
 * person, and a seed can have created many records.
 */
const REMOVAL_TIMEOUT_MS = 1_800_000;

/** Where every answer about a removal that is not one comes. */
const ERROR_CHANNEL = 'seed:remove:error';

/** How long the read of what a sweep would take may take: the target's automation, then one read per object. */
const SWEEP_READ_TIMEOUT_MS = 150_000;

/** What the card says of a call the seed left open: no next run waits on it, as one of Sync's does. */
const SEED_CALL_KEYS: RemovalCallKeys = {
  settled: 'seed.removal.callSettled',
  settledByList: 'seed.removal.callSettledByList',
  stillNamed: 'seed.removal.callStillNamed',
  unswept: 'seed.removal.callUnswept',
  unchecked: 'seed.removal.callUnchecked',
  uncheckedUser: 'seed.removal.callUncheckedUser',
  judged: 'seed.removal.callJudged',
};

/** What it says of that call where the target allows no delete, and so no sweep. */
const SEED_PRODUCTION_CALL_KEYS = {
  list: 'seed.removal.callProduction',
  word: 'seed.removal.callProductionWord',
} as const;

/** What `seed:remove` answers. */
interface RemoveAnswer {
  result: SeedRemovalResult;
  operationId: string;
}

/** What `seed:remove:sweep` answers. */
type SweepAnswer = PayloadOf<'seed:remove:sweep:response'>;

/**
 * What a sweep asked with the removal would take, read as the confirmation's
 * sweep is ticked and listed before the user types the org's name: what the
 * target's automation made for the run, as its user, that the run did not
 * write, what it keeps and the ticks that take that too — Forge's sweep,
 * listed as Forge lists it, in its words: a seed is a run. Read only; the
 * sweep reads again as the removal begins, and takes what it can before the
 * run's records go.
 */
const SeedRemovalSweep: React.FC<{
  runId: string;
  org: string;
  /** What the command line names the target by: its alias of its own, or `<alias>`. */
  targetWord: string;
  ticks: SweepTicks;
  onTicksChange: (ticks: SweepTicks) => void;
  /**
   * Told what it read, null until it has, and whether the list settled the
   * call the seed names: what the confirmation reads the automation of, and
   * whether anything is left for it to take.
   */
  onListing: (listing: ForgeSweepListing | null, callSettled: boolean) => void;
}> = ({ runId, org, targetWord, ticks, onTicksChange, onListing }) => {
  const { t } = useTranslation();
  const headingId = useId();
  const read = useBridgeMutation<SweepAnswer>('seed:remove:sweep', {
    responseType: 'seed:remove:sweep:response',
    errorType: 'seed:remove:sweep:error',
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
      <p data-testid="seed-sweep-error" className="text-status-warning">
        {t('runRemoval.sweep.error', {
          org,
          reason: sweepListErrorWords(t, { ...read, error: read.error }),
        })}
      </p>
    );
  } else if (!listing) {
    body = (
      <p data-testid="seed-sweep-loading" className="text-text-secondary">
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
            module="seed"
            keys={SEED_CALL_KEYS}
          />
        )}
        <ForgeSweepListingView listing={listing} ticks={ticks} onTicksChange={onTicksChange} />
      </>
    );
  }
  return (
    <section
      aria-labelledby={headingId}
      data-testid="seed-removal-sweep"
      className="mt-2 flex flex-col gap-1 text-[11px] text-text-primary"
    >
      <h4 id={headingId} className="text-[11px] font-semibold">
        {t('runRemoval.sweep.title', { org })}
      </h4>
      {body}
    </section>
  );
};

/** Props for {@link SeedRunRemoval}. */
export interface SeedRunRemovalProps {
  /** The run, by its result's `operationId`. */
  runId: string;
  /** Told once per answer to a removal, a refusal included: the list of earlier seeds reads again. */
  onAnswered?: () => void;
  /** The mark of the rewind that took the run back, when one did: see {@link backAfterRemoval}. */
  rewound?: RewoundMark;
  /** What the results beside the card count as created, per object: the card says what it holds more. */
  counted?: ReadonlyArray<ObjectCount>;
}

/** Some records of an object. */
interface ObjectCount {
  objectApiName: string;
  count: number;
}

/**
 * What a run holds beyond what its results count, per object: a task the org
 * wrote with an email of the run goes with it, and is none it created. Empty
 * when nothing does, or when the two do not differ by those alone.
 */
function madeWithThem(
  kept: SeedRunRemovalInfo,
  counted: ReadonlyArray<ObjectCount>,
): ObjectCount[] {
  const said = new Map(counted.map(({ objectApiName, count }) => [objectApiName, count]));
  const more = (kept.createdByObject ?? kept.left).flatMap(({ objectApiName, count }) => {
    const over = count - (said.get(objectApiName) ?? 0);
    return over > 0 ? [{ objectApiName, count: over }] : [];
  });
  const total = (of: ReadonlyArray<ObjectCount>): number =>
    of.reduce((sum, { count }) => sum + count, 0);
  return total(more) === kept.created - total(counted) ? more : [];
}

/**
 * What a Seed run created, and its removal, from the run's results. The
 * command line could take a run back from its summary; the panel offered
 * nothing, and a seed written from it stayed in the org.
 *
 * What the run created is read from what the extension kept, in this window
 * or before it was reloaded — nothing is asked of the org until a removal is
 * confirmed. The removal takes the records the run inserted and nothing else,
 * the last object written first, and, when asked, sweeps first what the
 * target's automation created during the run: a flow that opens a task on
 * each contact left those tasks behind. The
 * confirmation names the org, typed, and the records per object; a record
 * changed since the run stays unless included. Where Production Guard allows
 * no delete — a production org, as a Forge run's removal reads it — nothing is
 * offered, and the card says why. A removal under way can be stopped from the
 * card, as from Live Operations, between two calls to the org; what it left is
 * offered again.
 *
 * A seed whose removal found its records gone — a checkpoint's rewind had
 * deleted them — and whose rewind was undone since has them back in the org,
 * and its card said nothing was left: it offers to remove again every record
 * the seed created, and says that the undo dated them as changed since the
 * seed, which stay unless included.
 */
export const SeedRunRemoval: React.FC<SeedRunRemovalProps> = ({
  runId,
  onAnswered,
  rewound,
  counted,
}) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const [confirming, setConfirming] = useState(false);
  const [includeChanged, setIncludeChanged] = useState(false);
  const { sweep, setSweep, ticks, setTicks, asked } = useRemovalSweep();
  /** What the sweep's list says, while it is shown: what fires as its records go is read with the run's. */
  const [sweepListing, setSweepListing] = useState<ForgeSweepListing | null>(null);
  /**
   * Set, until the confirmation closes, once its list settled the call the
   * seed names: whether that list says nothing else of the seed is left.
   */
  const [settledByList, setSettledByList] = useState<{ nothingLeft: boolean } | null>(null);
  /** The confirmation's box: the removal mutes what it fires, through the org's own bypass. */
  const [muteAutomation, setMuteAutomation] = useState(false);
  const info = useBridgeQuery<{
    info: SeedRunRemovalInfo | null;
    dropped?: SeedRunDropped;
    cleanupLine?: string;
  }>('seed:removal:info', { runId }, { errorType: ERROR_CHANNEL });
  const removal = useBridgeMutation<RemoveAnswer>('seed:remove', {
    responseType: 'seed:remove:response',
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
  const automationRead = useBridgeMutation<RunRemovalAutomationAnswer>('seed:remove:automation', {
    responseType: 'seed:remove:automation:response',
    errorType: 'seed:remove:automation:error',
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
  // Once per answer, whatever the caller hands in.
  const onAnsweredRef = useRef(onAnswered);
  useEffect(() => {
    onAnsweredRef.current = onAnswered;
  }, [onAnswered]);
  useEffect(() => {
    if (!answered && !refused) return;
    refetch();
    onAnsweredRef.current?.();
  }, [answered, refused, refetch]);

  const kept = info.data?.info;
  // Told to the results of the run beside the card, which went on offering
  // to open, verify and keep in a checkpoint records that are gone.
  useNoteRunDeletion(
    runId,
    kept
      ? kept.removed && kept.created > 0 && !backAfterRemoval(rewound, kept.removed.removedAt)
        ? {
            at: kept.removed.removedAt,
            // A call left open may have written records no count here holds.
            whole: kept.left.length === 0 && !kept.inFlight,
          }
        : 'none'
      : undefined,
  );
  // Dropped by the bound on the runs' files, its records still in its org:
  // what it left and where, and the line that lists them. It said the run
  // was dropped or had created nothing, and named a rewind or an emptying of
  // its objects alone.
  const dropped = info.data?.dropped;
  const cleanupLine = info.data?.cleanupLine;
  if (info.data && !kept && dropped && cleanupLine) {
    const left = dropped.left.reduce((sum, { count }) => sum + count, 0);
    const droppedFrom = orgs.find((o) => o.id === dropped.targetOrgId);
    const droppedOrg = orgDisplayName(droppedFrom, dropped.targetOrgId);
    return (
      <div className="flex flex-col gap-1" data-testid="seed-removal-dropped">
        <p className="text-[11px] text-text-secondary">
          {t('seed.removal.dropped', {
            count: left,
            formatted: formatNumber(left),
            org: droppedOrg,
            date:
              formatStoredDate(dropped.droppedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
            objects: listWords(
              dropped.left.map(({ objectApiName }) => objectApiName),
              (key) => t(key),
            ),
          })}
        </p>
        <code
          className="rounded-sm border border-subtle bg-surface-1 px-2 py-1 font-mono text-[11px] break-all select-all"
          data-testid="seed-removal-cleanup-line"
        >
          {cleanupLine}
        </code>
        {/* Every way that deletes them is refused in a production org. */}
        <p className="text-[11px] text-text-secondary">
          {droppedFrom && !isDevelopmentOrg(droppedFrom)
            ? t('seed.removal.droppedInProduction', { org: droppedOrg })
            : t('seed.removal.droppedWays')}
        </p>
      </div>
    );
  }
  if (info.data && !kept) {
    return (
      <p className="text-[11px] text-text-secondary" data-testid="seed-removal-not-kept">
        {t('seed.removal.notKept')}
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
  // Every record the seed created, offered again once an undo brought back
  // what its removal found gone; what is left otherwise.
  const again =
    backAfterRemoval(rewound, kept.removed?.removedAt) && (kept.createdByObject ?? []).length > 0;
  const undoneOn =
    again && rewound?.undoneAt !== undefined
      ? (formatStoredDate(rewound.undoneAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'))
      : undefined;
  // A REST call the seed stopped during that no sweep settled: the
  // removal's sweep settles it once it finds nothing of it left in its
  // window, whatever is left of the seed's records. Offered only for those,
  // a seed removed once without the sweep had no way out, and stayed partial.
  const callNamed = kept.inFlight !== undefined && kept.inFlight.job !== true;
  /** What that sweep leaves of the call to delete by hand, for an object people fill by hand. */
  const handWork = kept.inFlight && callHandWorkSaid(t, kept.inFlight, kept.startedAt);
  /** Nothing of the seed left but what the sweep's last list showed, or its last sweep could not read. */
  const sweepAlone =
    (sweepLeft > 0 || sweepUnread) && !again && kept.left.length === 0 && !callNamed;
  const offered = again || kept.left.length > 0 || callNamed || sweepAlone;

  let action: React.ReactNode = null;
  if (offered && kept.refusal) {
    action = (
      <div className="flex flex-col gap-0.5" data-testid="seed-removal-refused">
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
        {/* No sweep goes there: said refused and no more, the call had no way
            out of the card, and the seed read as open for good. */}
        {kept.refusal.code === 'GUARD_BLOCKED' &&
          callNamed &&
          kept.inFlight &&
          kept.runFile !== undefined && (
            <ProductionCall
              call={kept.inFlight}
              userUntold={kept.userUntold === true}
              runFile={kept.runFile}
              targetWord={targetWord}
              org={org}
              module="seed"
              keys={SEED_PRODUCTION_CALL_KEYS}
            />
          )}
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
          // Ticked for a seed that stopped during a call: its sweep is what settles it.
          // For what the last list showed alone too: nothing else takes it.
          setSweep(callNamed || sweepAlone);
          setMuteAutomation(false);
          setConfirming(true);
        }}
        data-testid={again ? 'seed-removal-remove-again' : 'seed-removal-remove'}
        className="self-start text-[11px]"
      >
        {again
          ? t('runResults.rewound.removeAgain')
          : kept.removed
            ? t('runRemoval.sync.removeLeft')
            : t('runRemoval.sync.remove')}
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
    });
    setSettledByList(null);
    setConfirming(false);
  };
  /** The confirmation again, its sweep ticked by this gesture and its list read. */
  const askSweep = (): void => {
    setIncludeChanged(false);
    setSweep(true);
    setMuteAutomation(false);
    setConfirming(true);
  };
  const result = removal.data?.result;
  const plan = again ? (kept.createdByObject ?? []) : kept.left;
  const others = counted ? madeWithThem(kept, counted) : [];
  // Its call settled by the list above, no record of the seed left and
  // nothing of the automation's found: confirmed all the same, the removal
  // was refused as done already to a person who did as told. A list that
  // could not read all it looks for lets the removal's sweep read again.
  const nothingLeft = settledByList?.nothingLeft === true && plan.length === 0;
  /** Closed: a call its list settled is no longer named, by the card and by the list of seeds. */
  const closeConfirmation = (): void => {
    setConfirming(false);
    if (!settledByList) return;
    setSettledByList(null);
    refetch();
    onAnsweredRef.current?.();
  };
  // Partial for a call or a job of the seed still open, every record its
  // file names gone: said so, the call and the jobs named above.
  const leftOpen =
    result?.status === 'partial' &&
    tookAllItsRecords(result.objects) &&
    (result.sweep === undefined || result.sweep.status === 'success') &&
    ((result.inFlightCall !== undefined && !result.inFlightCall.settled) ||
      (kept.jobs ?? []).length > 0);

  return (
    <section
      className="flex flex-col gap-2 rounded-sm border border-subtle bg-surface-1 p-2"
      data-testid="seed-removal"
      aria-label={t('runRemoval.sync.title')}
    >
      <h5 className="text-xs font-semibold text-text-primary">{t('runRemoval.sync.title')}</h5>
      {/* Of a seed whose file names nothing it created but a call or a Bulk API
          job, "0 created" read false: either may have created rows no file names. */}
      {(kept.created > 0 || (!callNamed && (kept.jobs ?? []).length === 0)) && (
        <p className="text-[11px] text-text-secondary" data-testid="seed-removal-created">
          {others.length > 0
            ? t('seed.removal.createdWithOthers', {
                count: kept.created,
                formatted: formatNumber(kept.created),
                counted: formatNumber(
                  kept.created - others.reduce((sum, { count }) => sum + count, 0),
                ),
                others: others
                  .map(
                    ({ objectApiName, count }) =>
                      `${withColon(objectApiName)} ${formatNumber(count)}`,
                  )
                  .join(', '),
                org,
              })
            : t('seed.removal.created', {
                count: kept.created,
                formatted: formatNumber(kept.created),
                org,
              })}
        </p>
      )}
      {/* A job no line answers leaves the removal partial: said here with what settles it. */}
      <RunJobsLeft
        jobs={kept.jobs ?? []}
        runFile={kept.runFile}
        targetWord={targetWord}
        org={org}
        module="seed"
      />
      {kept.removed && removedOn !== undefined && (
        <ForgeRunRemovalMark mark={kept.removed} date={removedOn} />
      )}
      {/* Nothing of the seed left but its call: offered to remove what it
          created with none of it left, the card gave no reason to. */}
      {callNamed && kept.inFlight && !kept.refusal && plan.length === 0 && !result && (
        <p className="text-[11px] text-status-warning" data-testid="seed-removal-call-alone">
          {t('seed.removal.callAlone', { call: callNamedOf(t, kept.inFlight), org })}
          {handWork !== undefined && ` ${handWork}`}
        </p>
      )}
      {sweepAlone && sweepLeft > 0 && !kept.refusal && (
        <p className="text-[11px] text-status-warning" data-testid="seed-removal-sweep-left">
          {t('runRemoval.sweep.left', {
            count: sweepLeft,
            formatted: formatNumber(sweepLeft),
            org,
          })}
        </p>
      )}
      {action}
      {removal.loading && (
        <div className="flex flex-wrap items-center gap-2">
          <p
            ref={removingLine}
            role="status"
            tabIndex={-1}
            className="text-[11px] text-text-secondary focus:outline-hidden"
            data-testid="seed-removal-removing"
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
              data-testid="seed-removal-cancel"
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
              notKept: 'seed.removal.notKept',
              callUnswept: SEED_CALL_KEYS.unswept,
              elsewhere: kept.runningElsewhere === true,
            },
          )}
          module="seed"
          data-testid="seed-removal-error"
        />
      )}
      {result?.inFlightCall && (
        <RemovalCallSaid
          call={result.inFlightCall}
          targetWord={targetWord}
          org={org}
          module="seed"
          keys={SEED_CALL_KEYS}
        />
      )}
      {result && (
        <ForgeRunRemovalResult
          result={result}
          org={org}
          {...(leftOpen ? { titleKey: 'seed.removal.resultLeftOpen' } : {})}
          {...(offered && !kept.refusal ? { onTakeBackMade: askSweep } : {})}
        />
      )}
      <ActNotesPart notices={result?.notices} testId="seed-removal-notes" />
      <DangerConfirm
        open={confirming}
        onClose={closeConfirmation}
        {...(nothingLeft ? { held: t('seed.removal.nothingLeftToConfirm') } : {})}
        onConfirm={confirmRemoval}
        title={t(
          sweepAlone ? 'runRemoval.question.sweepAloneTitle' : 'runRemoval.sync.removeTitle',
          { org },
        )}
        // None of the seed's records left, it is what the sweep below lists
        // that goes: what the automation made, or what the open call wrote.
        description={t(
          plan.length > 0
            ? 'runRemoval.question.deletes'
            : sweepAlone
              ? 'runRemoval.question.sweepAlone'
              : callNamed
                ? 'runRemoval.question.callAlone'
                : 'runRemoval.question.deletesUncounted',
          { org },
        )}
        details={(sweepAlone
          ? ['runRemoval.question.sweepAloneDescription']
          : ['seed.removal.removeDescription', 'seed.removal.changedRule']
        ).map((key) => t(key, { org }))}
        confirmText={org}
        confirmLabel={removalConfirmLabel(t, plan, sweep)}
      >
        <ForgeRunRemovalPlan
          plan={plan}
          linked={0}
          stays={t('runRemoval.question.stays', { org })}
          {...(removedOn !== undefined && !again && plan.length > 0 ? { leftBy: removedOn } : {})}
        />
        {undoneOn !== undefined && (
          <p className="mt-1.5" data-testid="seed-removal-again-note">
            {t('runRemoval.removeAgainNote', { date: undoneOn })}
          </p>
        )}
        <label className="flex items-center gap-2 mt-2 cursor-pointer">
          <input
            type="checkbox"
            checked={includeChanged}
            onChange={(e) => setIncludeChanged(e.target.checked)}
            data-testid="seed-removal-include-changed"
          />
          {t('runRemoval.sync.includeChanged')}
        </label>
        {/* Never ticked unasked: a sweep deletes records the run did not write. */}
        <label className="flex items-center gap-2 mt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={sweep}
            onChange={(e) => setSweep(e.target.checked)}
            data-testid="seed-removal-sweep-toggle"
          />
          {t('runRemoval.removeSweep')}
        </label>
        {sweep && confirming && (
          <SeedRemovalSweep
            runId={runId}
            org={org}
            targetWord={targetWord}
            ticks={ticks}
            onTicksChange={setTicks}
            onListing={takeListing}
          />
        )}
        {/* What the deletes fire, and the box that mutes it, read as the
            confirmation opens, as a Sync run's: it read nothing of it, and
            the mute was offered without saying what it would silence. */}
        <RunRemovalAutomation
          read={automationRead}
          runId={runId}
          org={org}
          targetOrgId={kept.targetOrgId}
          again={again}
          sweptObjects={sweep && sweepListing ? sweepTakenObjects(sweepListing, ticks) : []}
          mute={{ checked: muteAutomation, onChange: setMuteAutomation }}
          testId="seed-removal-automation"
          muteTestId="seed-removal-mute"
        />
      </DangerConfirm>
    </section>
  );
};
