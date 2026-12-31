import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eraser, Play, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import {
  backAfterRemoval,
  forgeOtherPartsLeft,
  forgeRemovalPlanCountsLeft,
  forgeRewoundRun,
  forgeRunCountsLeft,
  forgeRunHasLeft,
  forgeRunRowsUnanswered,
  orgDisplayName,
  rewoundNow,
  saysRunFileStop,
} from '@sandforge/shared';
import type {
  ForgeRemovalPlan,
  ForgeUndoResult,
  RewoundMark as RewoundMarkOf,
  RewoundNow,
} from '@sandforge/shared';
import { cn } from '../../theme';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import type { ForgeExecutionResult } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { REMOVAL_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { useRewoundMarks } from '../../hooks/useRewoundMarks';
import { ActNotesPart } from '../../components/ui/ActNotesPart';
import { RewoundMark } from '../../components/ui/RewoundMark';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { takenOrDeleted } from '../../utils/runCheckpoint';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { UnreadJobsEnded } from '../../components/ui/UnreadJobsEnded';
import { depthKeyOf } from './useForgeForm';
import type { ForgeRunConfig } from './useForgeForm';
import { configSubject, inputModeKeyOf } from './forgeRunConfig';
import { ForgeHistoryMasking } from './ForgeHistoryMasking';
import {
  ForgeRunRemovalConfirm,
  ForgeRunRemovalMark,
  ForgeRunRemovalResult,
  ForgeRunRemovalRunning,
  forgeRunCountsCreatedOf,
  setsLeftOf,
} from './ForgeRunRemovalView';
import { ForgeOtherPartsNote } from './ForgeOtherPartsNote';
import { relationsToEmptyOf } from './ForgeRelationsRemoval';
import { removalErrorShown, unreadJobLeftWords } from './removalRefusalWords';
import { ForgeRunSweepMark, useRemovalSweep } from './ForgeRemovalSweep';
import { percentOf, sampleNumber } from './sampleFigures';
import { rootsChosenWords } from './sampleRootsWords';
import { resumeFromHistory, retryFromHistory } from './goingOn';
import { retryInHistory, stoppedPartWay, type RetryInHistory } from './runLeft';

/** Map a run's outcome to its i18n key. */
const STATUS_KEYS: Record<ForgeExecutionResult['status'], string> = {
  success: 'forge.history.statusSuccess',
  partial: 'forge.history.statusPartial',
  failure: 'forge.history.statusFailure',
};

/** Map a run's outcome to the colour it is shown in. */
const STATUS_CLASSES: Record<ForgeExecutionResult['status'], string> = {
  success: 'text-status-success',
  partial: 'text-status-warning',
  failure: 'text-status-error',
};

/**
 * How the panel writes a stored date, or null when it is not one. Formatting
 * such a value threw "Invalid time value", and the history did not render.
 */
function shown(iso: string): string | null {
  return formatStoredDate(iso, 'yyyy-MM-dd HH:mm');
}

/** Whether the run stopped because its journal took no more lines, as its errors say. */
function stoppedByItsJournal(run: ForgeExecutionResult): boolean {
  return (run.errors ?? []).some(({ samples }) =>
    samples.some(({ messages }) => messages.some(saysRunFileStop)),
  );
}

/** What `forge:undo` answers. */
interface UndoAnswer {
  result: ForgeUndoResult;
  operationId: string;
}

/** Props for the ForgeHistoryPanel component. */
export interface ForgeHistoryPanelProps {
  /** Past runs the extension persisted, newest first. */
  entries: ForgeExecutionResult[];
  /**
   * The runs the history no longer lists whose records can still be removed,
   * by the plans the extension kept of them, newest first.
   */
  olderRuns?: ForgeRemovalPlan[];
  /** Error raised while loading the history, or null. */
  error: string | null;
  /** Refill the Forge form from a past run's configuration. */
  onReuseConfig: (config: ForgeRunConfig) => void;
  /** Read the history again: once a run's records were removed, its entry says so. */
  onHistoryChanged?: () => void;
}

/**
 * Past-runs list with one re-use button per entry, and the removal of the
 * records a run created.
 *
 * The extension keeps the last 20 runs together with the configuration that
 * produced each one, and nothing read that configuration back: a user cloning
 * the same graph every sprint retyped the whole form each time. Each entry
 * here refills the form from its stored config.
 *
 * It refills rather than launches, because Forge runs in three steps
 * (discover -> plan -> execute): the graph has to be rediscovered against the
 * orgs as they are today, and the user confirms the plan before any write.
 *
 * A run that created records offers to remove them — the only way before was
 * a command-line cleanup of everything the user had created since a date. The
 * confirmation names the org and the records per object; the extension
 * removes what its own history says the run created, and nothing it linked.
 * A removal that left some of them in the org — kept, or refused — says so
 * on the run, which then offers to remove what is left. The confirmation
 * offers a sweep beside the removal; a run whose records are all removed
 * already is offered the sweep alone, when the target dated its writes. A run
 * that created none and only lost the answer of calls it sent is offered it
 * too: the target may hold what they wrote.
 *
 * The history keeps twenty runs; a run it dropped whose records are still in
 * the org is listed under the older runs, from the removal plan the extension
 * kept of it, with the same removal.
 *
 * A run that stopped part way — a cancel, a failure, a window closed under
 * it — is offered to be taken up where it stopped (`resumable`): the
 * extension runs it again as its journal says it was set up — a run of whole
 * tables reading each object after the last record it wrote, a run from a
 * record reading its records again and linking to those it wrote — and the
 * execution screen follows it. Any other that left something to write, by a
 * stop or a refusal, offers its retry as its results do (`retryInHistory`): the
 * last of a clone's runs alone, between its two orgs, with what it was asked
 * beside its config; the one before it once the last was taken back, or what of
 * that one to delete first. A clone of the whole org, kept without what a
 * retry orders its writes by, says to delete it and clone again. Either refused
 * comes back to the run's results, which say why. A run whose ids were kept in
 * a journal that is gone says so, and offers neither a retry nor a removal.
 */
export const ForgeHistoryPanel: React.FC<ForgeHistoryPanelProps> = ({
  entries,
  olderRuns = [],
  error,
  onReuseConfig,
  onHistoryChanged,
}) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const [reusedFrom, setReusedFrom] = useState<string | null>(null);
  /** The run whose removal is being confirmed: its entry, or the plan kept of an older one. */
  const [confirming, setConfirming] = useState<ForgeExecutionResult | ForgeRemovalPlan | null>(
    null,
  );
  const [includeChanged, setIncludeChanged] = useState(false);
  const { sweep, setSweep, ticks, setTicks, asked } = useRemovalSweep();
  /** The confirmation's box: the removal mutes what it fires, through the target's own bypass. */
  const [muteAutomation, setMuteAutomation] = useState(false);
  /**
   * When the undo that brought back what the confirmed run's removal found
   * gone ended, as the panel writes it: the removal takes every record the
   * run created again. Null for a removal of what is left.
   */
  const [againAfter, setAgainAfter] = useState<string | null>(null);
  /** The run the last removal was asked for: its answer shows under it. */
  const [removingId, setRemovingId] = useState<string | null>(null);
  const removal = useBridgeMutation<UndoAnswer>('forge:undo', {
    responseType: 'forge:undo:response',
    errorType: 'forge:undo:error',
    timeoutMs: REMOVAL_TIMEOUT_MS,
    runOutlivesWait: true,
  });

  /** The removal as last asked: asked again as it was once its jobs have ended. */
  const [removalAsked, setRemovalAsked] = useState<{ sweep?: true }>({});

  // Once a removal answered, its entry carries the mark: read the history again.
  const answered = removal.data;
  useEffect(() => {
    if (answered) onHistoryChanged?.();
  }, [answered, onHistoryChanged]);

  const orgLabel = (orgId: string | undefined): string | undefined =>
    orgDisplayName(orgs.find((o) => o.id === orgId)) || undefined;
  /** The runs whose records a removal could take now, by `forgeId`. */
  const removable = useMemo(
    () => new Set(entries.filter(forgeRunHasLeft).map((e) => e.forgeId)),
    [entries],
  );
  const confirmingOrg = (confirming && orgLabel(confirming.targetOrgId)) ?? '';
  const { markOf, notices: rewindNotices } = useRewoundMarks(
    entries.length === 0 && olderRuns.length === 0,
  );
  /** The mark of the rewind that took a run back, when one did. */
  const marked = (run: ForgeExecutionResult | ForgeRemovalPlan): RewoundMarkOf | undefined => {
    const facts = forgeRewoundRun(run);
    return facts ? markOf(facts) : undefined;
  };
  /**
   * What the rewinds that stand took back of a run, for what would go on from
   * it: read once a run, each line of the history asking it of the others.
   */
  const rewoundAway = useMemo(() => {
    const read = new Map<ForgeExecutionResult, RewoundNow | undefined>();
    return (run: ForgeExecutionResult): RewoundNow | undefined => {
      if (!read.has(run)) {
        const facts = forgeRewoundRun(run);
        read.set(run, facts && rewoundNow(markOf(facts)));
      }
      return read.get(run);
    };
  }, [markOf]);
  /** What the retry of a run goes without, or why there is none and what to do instead. */
  const retryHintOf = (
    run: ForgeExecutionResult,
    onward: RetryInHistory,
    orgsHere: boolean,
  ): string | undefined => {
    if (onward.offers === 'cloneAgain') return t('forge.history.noRetryWholeOrg');
    if (!orgsHere) return t('forge.history.retryOrgGone');
    if (onward.offers === 'deleteFirst') {
      return t('forge.history.retryLaterDeleted', {
        date: shown(onward.run.timestamp) ?? t('common.dateUnknown'),
      });
    }
    if (run.choices) return undefined;
    return t(
      run.config?.anonymizePII
        ? 'forge.history.retryAsDefault'
        : 'forge.history.retryAsDefaultAsIs',
    );
  };
  /**
   * Whether an undo brought back what the run's removal found gone, and the
   * records it created can be counted for a removal of them all again.
   */
  const backAgain = (
    run: ForgeExecutionResult | ForgeRemovalPlan,
    mark: RewoundMarkOf | undefined,
  ): boolean =>
    backAfterRemoval(mark, run.undo?.removedAt) && forgeRunCountsCreatedOf(run).length > 0;
  /** A run's mark, under its line: a rewind took it back. */
  const rewoundOf = (run: ForgeExecutionResult | ForgeRemovalPlan): React.ReactNode => {
    const mark = marked(run);
    return mark ? (
      <RewoundMark
        mark={mark}
        undoneAfterRemoval={backAgain(run, mark)}
        testId={`forge-history-rewound-${run.forgeId}`}
      />
    ) : null;
  };

  if (entries.length === 0 && olderRuns.length === 0) {
    // A background fetch with nothing to show is silent; a failed one says so,
    // rather than leaving the user to wonder where their runs went.
    return error ? (
      <p
        data-testid="forge-history-error"
        role="status"
        className="text-[10px] text-text-secondary mt-2"
      >
        {t('forge.history.loadError')}
      </p>
    ) : null;
  }

  const confirmRemoval = (): void => {
    if (!confirming) return;
    setRemovingId(confirming.forgeId);
    const payload = {
      forgeId: confirming.forgeId,
      includeChanged,
      ...asked,
      ...(againAfter !== null ? { again: true } : {}),
      ...(muteAutomation ? { muteAutomation: true } : {}),
    };
    setRemovalAsked(payload);
    removal.mutate(payload);
    setConfirming(null);
  };

  /** The confirmation of a run's removal, its sweep ticked by this gesture and its list read. */
  const askSweep = (entry: ForgeExecutionResult): void => {
    setIncludeChanged(false);
    setSweep(true);
    setMuteAutomation(false);
    setAgainAfter(null);
    setConfirming(entry);
  };

  /**
   * Under a run: what its removals did, the removal it offers — of what they
   * left, once one left records in the org — what became of it, or why it
   * offers none.
   */
  const removalOf = (entry: ForgeExecutionResult | ForgeRemovalPlan): React.ReactNode => {
    const mine = removingId === entry.forgeId;
    const org = orgLabel(entry.targetOrgId);
    const answer = mine ? removal.data?.result : undefined;
    // An older run is listed only while its kept plan has records to remove.
    const keptPlan = 'objects' in entry;
    const recordsLeft = keptPlan ? forgeRemovalPlanCountsLeft(entry) : forgeRunCountsLeft(entry);
    /** The rows it sent and got no answer for, which a removal looks for. */
    const unanswered = keptPlan ? 0 : forgeRunRowsUnanswered(entry);
    // Said above the action, not in its place: a removal that left records
    // marked the run, and the run offered nothing more — what it left could
    // only be deleted by hand.
    const mark = entry.undo ? (
      <ForgeRunRemovalMark
        mark={entry.undo}
        date={shown(entry.undo.removedAt) ?? t('common.dateUnknown')}
      />
    ) : null;
    const rewound = marked(entry);
    // Its removal found its records gone, and the rewind's undo brought them
    // back: the run said nothing was left, and offered no removal of them.
    const undoneOn =
      backAgain(entry, rewound) && rewound?.undoneAt !== undefined
        ? (shown(rewound.undoneAt) ?? t('common.dateUnknown'))
        : undefined;
    let action: React.ReactNode = null;
    if (entry.journalGone) {
      // Its ids were in its journal, which is gone: said, and nothing offered.
      action = (
        <p
          data-testid={`forge-history-journal-gone-${entry.forgeId}`}
          className="text-[10px] text-text-secondary"
        >
          {t('forge.history.journalGone')}
        </p>
      );
    } else if (!keptPlan && (!entry.idRemapCreated || !entry.targetOrgId)) {
      // Recorded before a run kept what it created and where: said only of a
      // run that did write something.
      if (!entry.undo && (entry.createdCount ?? entry.idRemapCount) > 0) {
        action = (
          <p
            data-testid={`forge-history-remove-unrecorded-${entry.forgeId}`}
            className="text-[10px] text-text-secondary"
          >
            {t('forge.history.removeNotRecorded')}
          </p>
        );
      }
    } else if (undoneOn !== undefined && org) {
      action = (
        <Button
          variant="secondary"
          size="sm"
          icon={<Trash2 size={11} />}
          loading={mine && removal.loading}
          disabled={removal.loading}
          onClick={() => {
            setIncludeChanged(false);
            setSweep(false);
            setMuteAutomation(false);
            setAgainAfter(undoneOn);
            setConfirming(entry);
          }}
          data-testid={`forge-history-remove-again-${entry.forgeId}`}
          className="self-start text-[11px]"
        >
          {t('runResults.rewound.removeAgain')}
        </Button>
      );
    } else if (keptPlan || removable.has(entry.forgeId)) {
      action = org ? (
        <Button
          variant="secondary"
          size="sm"
          icon={<Trash2 size={11} />}
          loading={mine && removal.loading}
          disabled={removal.loading}
          onClick={() => {
            setIncludeChanged(false);
            setSweep(false);
            setMuteAutomation(false);
            setAgainAfter(null);
            setConfirming(entry);
          }}
          data-testid={`forge-history-remove-${entry.forgeId}`}
          className="self-start text-[11px]"
        >
          {recordsLeft.length === 0
            ? t('runRemoval.relations.action')
            : entry.undo
              ? t('forge.history.removeLeft')
              : t('forge.history.remove')}
        </Button>
      ) : (
        <p
          data-testid={`forge-history-remove-org-gone-${entry.forgeId}`}
          className="text-[10px] text-text-secondary"
        >
          {t('forge.history.removeOrgGone')}
        </p>
      );
    } else if (setsLeftOf(entry) && org) {
      // None of its own records left, but what its last removal kept: the
      // sets the target's duplicate rules made of them, which no plan lists,
      // read again once the records changed since are included. Offered the
      // sweep alone, the run left such a set in the org, empty. Its
      // confirmation offers the sweep too.
      action = (
        <Button
          variant="secondary"
          size="sm"
          icon={<Trash2 size={11} />}
          loading={mine && removal.loading}
          disabled={removal.loading}
          onClick={() => {
            setIncludeChanged(false);
            setSweep(false);
            setMuteAutomation(false);
            setAgainAfter(null);
            setConfirming(entry);
          }}
          data-testid={`forge-history-remove-sets-${entry.forgeId}`}
          className="self-start text-[11px]"
        >
          {t('forge.history.removeLeft')}
        </Button>
      );
    } else if (entry.undo && entry.writtenBetween && org) {
      // Nothing of the run left to remove: what its target's automation
      // created during it may be, and the sweep alone is offered.
      action = (
        <Button
          variant="secondary"
          size="sm"
          icon={<Eraser size={11} />}
          loading={mine && removal.loading}
          disabled={removal.loading}
          onClick={() => askSweep(entry)}
          data-testid={`forge-history-sweep-${entry.forgeId}`}
          className="self-start text-[11px]"
        >
          {t('forge.history.sweepAction')}
        </Button>
      );
    } else if (unanswered > 0 && org) {
      // It names no record to delete, and the target may hold those its calls
      // sent: a clone of the same records asks to look for them first.
      action = (
        <Button
          variant="secondary"
          size="sm"
          icon={<Eraser size={11} />}
          loading={mine && removal.loading}
          disabled={removal.loading}
          onClick={() => askSweep(entry)}
          data-testid={`forge-history-unanswered-${entry.forgeId}`}
          className="self-start text-[11px]"
        >
          {t('forge.history.removeUnanswered')}
        </Button>
      );
    }
    const swept = entry.sweep ? <ForgeRunSweepMark mark={entry.sweep} /> : null;
    // A part of a run taken up or retried with nothing left of its own: read
    // alone, it says the run is gone while the part before it holds it all.
    // The answer of its removal, shown under it, says so itself.
    const others =
      org && !answer && recordsLeft.length === 0
        ? forgeOtherPartsLeft(entry, [...entries, ...olderRuns])
        : [];
    if (!mark && !swept && !action && !mine && others.length === 0) return null;
    return (
      <div className="flex flex-col gap-1">
        {mark}
        {swept}
        <ForgeOtherPartsNote
          parts={others}
          org={org ?? ''}
          testId={`forge-history-other-parts-${entry.forgeId}`}
        />
        {action}
        {mine && removal.loading && (
          <ForgeRunRemovalRunning requestId={removal.requestId} testId="forge-history-removing" />
        )}
        {mine && removal.error && (
          <ErrorBanner
            {...removalErrorShown(t, { ...removal, error: removal.error }, { org: org ?? '' })}
            module="forge"
            data-testid="forge-history-remove-error"
          />
        )}
        {mine && (
          <UnreadJobsEnded
            jobs={removal.errorPayload?.unreadJobs}
            orgName={org ?? ''}
            act="removal"
            left={unreadJobLeftWords(
              t,
              keptPlan ? 'byHand' : removalAsked.sweep ? 'swept' : 'unswept',
              org ?? '',
            )}
            onEnded={(jobs) => removal.mutate({ ...removalAsked, acceptUnreadJobs: jobs })}
          />
        )}
        {answer && (
          <ForgeRunRemovalResult
            result={answer}
            org={org ?? ''}
            // The kept plan of an older run holds no id map: it is offered no sweep.
            {...(!keptPlan && removable.has(entry.forgeId) && org
              ? { onTakeBackMade: () => askSweep(entry) }
              : {})}
            {...(!keptPlan && (entry.writtenBetween || unanswered > 0) && !entry.journalGone && org
              ? { onListCalls: () => askSweep(entry) }
              : {})}
          />
        )}
        <ActNotesPart notices={answer?.notices} testId="forge-history-removal-notes" />
      </div>
    );
  };

  return (
    <div data-testid="forge-history-panel" className="flex flex-col gap-1.5 mt-2">
      <div className="text-[10px] text-text-secondary uppercase tracking-widest">
        {t('forge.history.title')}
      </div>
      <ActNotesPart notices={rewindNotices} testId="forge-history-rewinds" />

      {entries.map((entry) => {
        const config = entry.config;
        const when = shown(entry.timestamp) ?? t('common.dateUnknown');
        const subject = config ? configSubject(config) : undefined;
        const modeKey = config ? inputModeKeyOf(config.inputMode) : undefined;
        const depthKey = config ? depthKeyOf(config.depth) : undefined;
        const removalBlock = removalOf(entry);
        // Rewound since, what it wrote is not in the org to go on from; the
        // rewind undone, it is again.
        const takenBack = rewoundAway(entry) !== undefined;
        /** What is left of it can be written from here: between its two orgs, while both are registered. */
        const onward = retryInHistory(entry, entries, rewoundAway);
        const retry = onward?.offers === 'retry';
        const orgsHere = Boolean(orgLabel(entry.sourceOrgId) && orgLabel(entry.targetOrgId));
        const retryHintId = `forge-history-retry-hint-${entry.forgeId}`;
        const retryHint = onward && retryHintOf(entry, onward, orgsHere);

        return (
          <div
            key={entry.forgeId}
            data-testid={`forge-history-entry-${entry.forgeId}`}
            className="flex flex-col gap-1.5 px-3 py-2 rounded-md border border-subtle bg-surface-2"
          >
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-text-secondary">{when}</span>
                  {/* A run a cancel stopped reads as cancelled, in the neutral
                      colour, not as the partial status its objects came to. */}
                  {entry.interrupted ? (
                    <span className="text-[10px] font-semibold text-text-secondary">
                      {t('forge.history.statusInterrupted')}
                    </span>
                  ) : entry.cancelled ? (
                    <span className="text-[10px] font-semibold text-text-secondary">
                      {t('home.opStatus.cancelled')}
                    </span>
                  ) : (
                    <span className={cn('text-[10px] font-semibold', STATUS_CLASSES[entry.status])}>
                      {t(STATUS_KEYS[entry.status])}
                    </span>
                  )}
                </div>
                {config && (
                  <span className="block text-[11px] text-text-secondary truncate">
                    {[modeKey && t(modeKey), subject, depthKey && t(depthKey)]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
                {/* A run its own journal stopped read as one that ended
                    partial, with no word of why. */}
                {stoppedByItsJournal(entry) && (
                  <span
                    data-testid={`forge-history-stopped-by-file-${entry.forgeId}`}
                    className="block text-[11px] text-status-warning"
                  >
                    {t('forge.history.stoppedByFile')}
                  </span>
                )}
                {/* Which sample of the whole org it copied: the entry read as
                    every record of it. */}
                {entry.sample && (
                  <span
                    data-testid={`forge-history-sample-${entry.forgeId}`}
                    className="block text-[11px] text-text-secondary"
                  >
                    {t('forge.history.sample', {
                      share: percentOf(entry.sample.share),
                      seed: sampleNumber(entry.sample.seed),
                      // In the history's own words: the page loads no Review's.
                      draw: t(`forge.history.sampleDraw.${entry.sample.draw}`),
                    })}
                  </span>
                )}
                {/* How its roots were chosen — a window, the objects whose
                    roots it filtered, the fields it stratified by —: the
                    share above is then of the roots in the draw. A window of
                    the last days follows the day it is run again on. */}
                {entry.sample?.roots && (
                  <span
                    data-testid={`forge-history-sample-roots-${entry.forgeId}`}
                    className="block text-[11px] text-text-secondary"
                  >
                    {t(
                      entry.sample.roots.window?.lastDays !== undefined
                        ? 'forge.history.sampleRootsFollowing'
                        : 'forge.history.sampleRoots',
                      { roots: rootsChosenWords(t, entry.sample.roots) },
                    )}
                  </span>
                )}
                {/* Which records a clone from a query took: its line named
                    the query alone, not what it chose nor what it wrote. */}
                {entry.roots && (
                  <span
                    data-testid={`forge-history-roots-${entry.forgeId}`}
                    className="block text-[11px] text-text-secondary"
                  >
                    {t('forge.history.roots', {
                      count: entry.roots.read,
                      formatted: sampleNumber(entry.roots.read),
                      object: entry.roots.objectApiName,
                      written: sampleNumber(entry.roots.written + entry.roots.linked),
                    })}
                  </span>
                )}
              </div>

              {entry.resumable && entry.config && !takenBack && (
                <button
                  type="button"
                  data-testid={`forge-history-resume-${entry.forgeId}`}
                  onClick={() => resumeFromHistory(entry)}
                  title={t('forge.history.resumeHint')}
                  className={cn(
                    'shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium',
                    'border border-forge/30 bg-forge/5 text-hue-forge',
                    'hover:bg-forge/10 hover:border-forge/50 transition-colors',
                  )}
                >
                  <Play size={11} />
                  {t('forge.history.resume')}
                </button>
              )}
              {/* A partial run's results offer its retry, and go with the page:
                  closed or reloaded, nothing offered it again, and the clone
                  run a second time wrote it all twice. */}
              {retry && orgsHere && (
                <button
                  type="button"
                  data-testid={`forge-history-retry-${entry.forgeId}`}
                  onClick={() => retryFromHistory(entry)}
                  title={t('forge.history.retryHint')}
                  aria-describedby={retryHint ? retryHintId : undefined}
                  className={cn(
                    'shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium',
                    'border border-forge/30 bg-forge/5 text-hue-forge',
                    'hover:bg-forge/10 hover:border-forge/50 transition-colors',
                  )}
                >
                  <RefreshCw size={11} />
                  {t(stoppedPartWay(entry) ? 'forge.history.retryRest' : 'forge.history.retry')}
                </button>
              )}
              <button
                type="button"
                data-testid={`forge-history-rerun-${entry.forgeId}`}
                disabled={!config}
                onClick={() => {
                  if (!config) return;
                  onReuseConfig(config);
                  setReusedFrom(when);
                }}
                title={config ? t('forge.history.reuseHint') : t('forge.history.noConfig')}
                className={cn(
                  'shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium',
                  'border border-forge/30 bg-forge/5 text-hue-forge',
                  'hover:bg-forge/10 hover:border-forge/50 transition-colors',
                  'disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-forge/5',
                )}
              >
                <RotateCcw size={11} />
                {t('forge.history.reuse')}
              </button>
            </div>
            {retryHint && (
              <p
                id={retryHintId}
                data-testid={retryHintId}
                className="text-[10px] text-text-secondary"
              >
                {retryHint}
              </p>
            )}
            {rewoundOf(entry)}
            <ForgeHistoryMasking entry={entry} />
            {removalBlock}
            {/* Under the removal: the rewind reaches past what the run wrote. */}
            <RewindBeforeRun
              checkpoint={takenOrDeleted(entry.checkpoint)}
              orgId={entry.targetOrgId}
              beside="run"
              compact
              leftByRemoval={(entry.undo?.kept ?? 0) + (entry.undo?.refused ?? 0) > 0}
              testId={`forge-history-checkpoint-${entry.forgeId}`}
            />
          </div>
        );
      })}

      {olderRuns.length > 0 && (
        <div data-testid="forge-history-older" className="flex flex-col gap-1.5 mt-1">
          <div className="text-[10px] text-text-secondary uppercase tracking-widest">
            {t('forge.history.olderTitle')}
          </div>
          <p className="text-[10px] text-text-secondary">{t('forge.history.olderHint')}</p>
          {olderRuns.map((plan) => {
            // A run whose journal is gone still says what it left, which nothing can take now.
            const left = (
              plan.journalGone ? (plan.inJournal?.left ?? []) : forgeRemovalPlanCountsLeft(plan)
            ).reduce((sum, o) => sum + o.count, 0);
            /** What it filled of relations the org held, the one thing left of it once its records went. */
            const relations = left === 0 ? relationsToEmptyOf(plan) : 0;
            const org = orgLabel(plan.targetOrgId);
            return (
              <div
                key={plan.forgeId}
                data-testid={`forge-history-older-${plan.forgeId}`}
                className="flex flex-col gap-1.5 px-3 py-2 rounded-md border border-subtle bg-surface-2"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-text-secondary">
                    {shown(plan.timestamp) ?? t('common.dateUnknown')}
                  </span>
                  {plan.cancelled ? (
                    <span className="text-[10px] font-semibold text-text-secondary">
                      {t('home.opStatus.cancelled')}
                    </span>
                  ) : (
                    <span className={cn('text-[10px] font-semibold', STATUS_CLASSES[plan.status])}>
                      {t(STATUS_KEYS[plan.status])}
                    </span>
                  )}
                </div>
                {org && (
                  <span className="block text-[11px] text-text-secondary">
                    {t(
                      relations > 0 ? 'runRemoval.relations.older' : 'forge.history.olderRecords',
                      {
                        count: relations || left,
                        formatted: formatNumber(relations || left),
                        org,
                      },
                    )}
                  </span>
                )}
                {rewoundOf(plan)}
                {removalOf(plan)}
              </div>
            );
          })}
        </div>
      )}

      {reusedFrom !== null && (
        <p
          data-testid="forge-history-reused"
          role="status"
          className="text-[10px] text-hue-forge mt-0.5"
        >
          {t('forge.history.reused', { date: reusedFrom })}
        </p>
      )}

      <ForgeRunRemovalConfirm
        run={confirming}
        org={confirmingOrg}
        includeChanged={includeChanged}
        onIncludeChangedChange={setIncludeChanged}
        sweep={sweep}
        onSweepChange={setSweep}
        sweepTicks={ticks}
        onSweepTicksChange={setTicks}
        muteAutomation={muteAutomation}
        onMuteAutomationChange={setMuteAutomation}
        {...(againAfter !== null ? { againAfter } : {})}
        onClose={() => setConfirming(null)}
        onConfirm={confirmRemoval}
      />
    </div>
  );
};
