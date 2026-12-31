import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eraser, Trash2 } from 'lucide-react';
import {
  forgeRunCountsLeft,
  forgeRunCreatedSome,
  forgeRunRowsUnanswered,
  orgDisplayName,
} from '@sandforge/shared';
import type { ForgeExecutionResult, ForgeUndoResult } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { REMOVAL_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { useOrgStore } from '../../stores/useOrgStore';
import { useNoteRunDeletion } from '../../stores/useRunDeletionStore';
import { ActNotesPart } from '../../components/ui/ActNotesPart';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { UnreadJobsEnded } from '../../components/ui/UnreadJobsEnded';
import { formatStoredDate } from '../../utils/formatters';
import {
  ForgeRunRemovalConfirm,
  ForgeRunRemovalMark,
  ForgeRunRemovalResult,
  ForgeRunRemovalRunning,
} from './ForgeRunRemovalView';
import { ForgeOtherPartsOfRun } from './ForgeOtherPartsNote';
import { relationsToEmptyOf } from './ForgeRelationsRemoval';
import { removalErrorShown, unreadJobLeftWords } from './removalRefusalWords';
import { ForgeRunSweepMark, useRemovalSweep } from './ForgeRemovalSweep';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';
import { useHeldFailure } from '../../hooks/useHeldFailure';

/** What `forge:undo` answers. */
interface UndoAnswer {
  result: ForgeUndoResult;
  operationId: string;
}

/** Props for {@link ForgeResultsRemoval}. */
export interface ForgeResultsRemovalProps {
  /** The run the results show. */
  run: ForgeExecutionResult;
  /** The org it wrote to, by its id in the registry: the run's config names it. */
  targetOrgId: string | undefined;
  /**
   * Told once a removal took records of the run back, deleted or found gone:
   * a retry of it has nothing left to link to, and the extension refuses one.
   */
  onRemoved?: () => void;
}

/**
 * The removal of the records the run on screen created, from its results:
 * the removal the history of runs offers, with the same confirmation
 * (`ForgeRunRemovalConfirm`), and what it did shown in place. A removal that
 * left records in the org — kept, refused, or not reached before a cancel —
 * is followed by one of what it left. One that left records for what the
 * target's automation likely made offers the sweep, the confirmation opening
 * with it ticked and its list read. A run whose records are all removed
 * already is offered the sweep alone, when the target dated its writes, and so
 * is a run that created none and only lost the answer of calls it sent.
 *
 * The extension removes what its own history says the run created; what that
 * history now says of the run, once a removal answered, is read back from it
 * before anything more is offered: what is left, and when the last removal
 * left it.
 */
export const ForgeResultsRemoval: React.FC<ForgeResultsRemovalProps> = ({
  run,
  targetOrgId,
  onRemoved,
}) => {
  const { t } = useTranslation();
  const org = useOrgStore(
    (s) => orgDisplayName(s.orgs.find((o) => o.id === targetOrgId)) || undefined,
  );
  const [confirming, setConfirming] = useState(false);
  const [includeChanged, setIncludeChanged] = useState(false);
  const { sweep, setSweep, ticks, setTicks, asked } = useRemovalSweep();
  /** The confirmation's box: the removal mutes what it fires, through the target's own bypass. */
  const [muteAutomation, setMuteAutomation] = useState(false);
  const removal = useBridgeMutation<UndoAnswer>('forge:undo', {
    responseType: 'forge:undo:response',
    errorType: 'forge:undo:error',
    timeoutMs: REMOVAL_TIMEOUT_MS,
    runOutlivesWait: true,
  });
  /** The removal as last asked: asked again as it was once its jobs have ended. */
  const [removalAsked, setRemovalAsked] = useState<{ sweep?: true }>({});
  const history = useBridgeMutation<{ history: ForgeExecutionResult[] }>('forge:history:list', {
    responseType: 'forge:history:list:response',
  });

  /** Why the history was not read, up while Retry reads it again: Retry went with it, and its keyboard. */
  const historyError = useHeldFailure(history.error, history.loading);
  const historyErrorCode = useHeldFailure(history.errorCode, history.loading);

  // Once a removal answered, the run's entry carries what it did: read it back.
  const answered = removal.data;
  const readHistory = history.mutate;
  useEffect(() => {
    if (answered) readHistory();
  }, [answered, readHistory]);

  /*
   * The run as the history holds it since the last removal: undefined until
   * one answered and the history did, null when the history no longer holds
   * it. Before any removal, the run on screen is what the extension kept.
   */
  const reread = useMemo(
    () =>
      history.data
        ? (history.data.history.find((e) => e.forgeId === run.forgeId) ?? null)
        : undefined,
    [history.data, run.forgeId],
  );
  const entry = reread === undefined ? run : reread;
  /** A removal answered, and what it left is not known yet: nothing more is offered meanwhile. */
  const awaitingEntry = answered !== null && reread === undefined;
  const left = useMemo(() => (entry ? forgeRunCountsLeft(entry) : []), [entry]);
  /** Whether it left what the run filled of relations the org held, to empty again. */
  const relationsLeft = relationsToEmptyOf(entry) > 0;

  const took = reread?.undo !== undefined;
  useEffect(() => {
    if (took) onRemoved?.();
  }, [took, onRemoved]);

  // Told to the results above the card, which went on offering to open, verify
  // and keep in a checkpoint records that are gone.
  useNoteRunDeletion(
    run.forgeId,
    entry?.undo && !awaitingEntry
      ? { at: entry.undo.removedAt, whole: left.length === 0 && !relationsLeft }
      : undefined,
  );

  // A run that created nothing and filled nothing, or one kept before runs
  // said what they created, has nothing to take back from here.
  const created = useMemo(
    () => forgeRunCreatedSome(run) || relationsToEmptyOf(run, true) > 0,
    [run],
  );
  // One that took up or retried another has a run before it, whose records may all be there.
  const others =
    !created && org && run.retryOf !== undefined ? (
      <ForgeOtherPartsOfRun run={run} org={org} />
    ) : null;
  // One that only lost the answer of calls it sent may have left what they wrote.
  if ((!created && forgeRunRowsUnanswered(run) === 0) || !run.idRemapCreated) return others;
  /** The rows it got no answer for, which a removal looks for: none once one settled them. */
  const unanswered = entry ? forgeRunRowsUnanswered(entry) : 0;

  const confirmRemoval = (): void => {
    if (!entry) return;
    const payload = {
      forgeId: run.forgeId,
      includeChanged,
      ...asked,
      ...(muteAutomation ? { muteAutomation: true } : {}),
    };
    setRemovalAsked(payload);
    removal.mutate(payload);
    setConfirming(false);
  };

  /** The confirmation again, its sweep ticked by this gesture and its list read. */
  const askSweep = (): void => {
    setIncludeChanged(false);
    setSweep(true);
    setMuteAutomation(false);
    setConfirming(true);
  };

  let action: React.ReactNode = null;
  if (entry?.journalGone) {
    // Its ids were in its journal, which is gone: nothing can take them back from here.
    action = (
      <p data-testid="forge-results-journal-gone" className="text-xs text-text-secondary">
        {t('forge.history.journalGone')}
      </p>
    );
  } else if (entry && !awaitingEntry && (left.length > 0 || relationsLeft)) {
    action = org ? (
      <Button
        variant="secondary"
        size="md"
        icon={<Trash2 size={14} />}
        loading={removal.loading}
        disabled={removal.loading}
        onClick={() => {
          setIncludeChanged(false);
          setSweep(false);
          setMuteAutomation(false);
          setConfirming(true);
        }}
        data-testid="forge-results-remove"
        className="self-start"
      >
        {left.length === 0
          ? t('runRemoval.relations.action')
          : entry.undo
            ? t('forge.history.removeLeft')
            : t('forge.history.remove')}
      </Button>
    ) : (
      <p data-testid="forge-results-remove-org-gone" className="text-xs text-text-secondary">
        {t('forge.history.removeOrgGone')}
      </p>
    );
  } else if (entry && !awaitingEntry && entry.undo && entry.writtenBetween && org) {
    // Nothing of the run left to remove: what its target's automation
    // created during it may be, and the sweep alone is offered.
    action = (
      <Button
        variant="secondary"
        size="md"
        icon={<Eraser size={14} />}
        loading={removal.loading}
        disabled={removal.loading}
        onClick={askSweep}
        data-testid="forge-results-sweep"
        className="self-start"
      >
        {t('forge.history.sweepAction')}
      </Button>
    );
  } else if (!awaitingEntry && unanswered > 0 && org) {
    // It names no record to delete, and the target may hold those its calls
    // sent: a clone of the same records asks to look for them first.
    action = (
      <Button
        variant="secondary"
        size="md"
        icon={<Eraser size={14} />}
        loading={removal.loading}
        disabled={removal.loading}
        onClick={askSweep}
        data-testid="forge-results-unanswered"
        className="self-start"
      >
        {t('forge.history.removeUnanswered')}
      </Button>
    );
  }

  return (
    <div data-testid="forge-results-removal" className="flex flex-col gap-1.5">
      {entry?.undo && (
        <ForgeRunRemovalMark
          mark={entry.undo}
          date={
            formatStoredDate(entry.undo.removedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown')
          }
        />
      )}
      {entry?.sweep && <ForgeRunSweepMark mark={entry.sweep} />}
      {others}
      {action}
      {removal.loading && (
        <ForgeRunRemovalRunning requestId={removal.requestId} testId="forge-results-removing" />
      )}
      {removal.error && (
        <ErrorBanner
          {...removalErrorShown(t, { ...removal, error: removal.error }, { org: org ?? '' })}
          module="forge"
          data-testid="forge-results-remove-error"
        />
      )}
      <UnreadJobsEnded
        jobs={removal.errorPayload?.unreadJobs}
        orgName={org ?? ''}
        act="removal"
        left={unreadJobLeftWords(t, removalAsked.sweep ? 'swept' : 'unswept', org ?? '')}
        onEnded={(jobs) => removal.mutate({ ...removalAsked, acceptUnreadJobs: jobs })}
      />
      {awaitingEntry && historyError && (
        <div className="flex flex-col items-start gap-1.5">
          <ErrorBanner
            message={historyError}
            code={historyErrorCode}
            module="forge"
            data-testid="forge-results-history-error"
          />
          <Button
            ref={keyboardGoesOn}
            variant="secondary"
            size="sm"
            loading={history.loading}
            onClick={() => readHistory()}
            data-testid="forge-results-history-retry"
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {answered && (
        <ForgeRunRemovalResult
          result={answered.result}
          org={org ?? ''}
          {...(entry && !awaitingEntry && !entry.journalGone && left.length > 0 && org
            ? { onTakeBackMade: askSweep }
            : {})}
          {...(entry &&
          !awaitingEntry &&
          !entry.journalGone &&
          (entry.writtenBetween || unanswered > 0) &&
          org
            ? { onListCalls: askSweep }
            : {})}
        />
      )}
      <ActNotesPart notices={answered?.result.notices} testId="forge-removal-notes" />
      <ForgeRunRemovalConfirm
        run={confirming ? entry : null}
        org={org ?? ''}
        includeChanged={includeChanged}
        onIncludeChangedChange={setIncludeChanged}
        sweep={sweep}
        onSweepChange={setSweep}
        sweepTicks={ticks}
        onSweepTicksChange={setTicks}
        muteAutomation={muteAutomation}
        onMuteAutomationChange={setMuteAutomation}
        onClose={() => setConfirming(false)}
        onConfirm={confirmRemoval}
      />
    </div>
  );
};
