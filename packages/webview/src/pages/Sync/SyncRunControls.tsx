import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyOnce, loadOnce } from '../../utils/loadOnce';
import { useSyncRunControls } from './useSyncRunControls';

/**
 * The question Stop asks, loaded once for its `lazy` and its preload alike:
 * the dialog and what it is built on are 15 kB the page parsed before it
 * painted, for a run not started yet. Fetched as a run starts rather than at
 * the click, it is drawn on the spot when Stop is pressed on a run that
 * writes.
 */
const loadStopQuestion = loadOnce(() =>
  withEnglish(() => import('../../components/ui/DangerConfirm'), [])().then((module) => ({
    default: module.DangerConfirm,
  })),
);
const StopQuestion = lazyOnce(loadStopQuestion);

/** Props for {@link SyncRunControls}. */
export interface SyncRunControlsProps {
  /** The id of the request that started the run, which the extension runs it under. */
  operationId: string | null;
  /**
   * A run writes, so it can be paused and its cancel is confirmed; a
   * simulation writes nothing, so it is only stopped, without a question.
   */
  kind: 'run' | 'simulation';
  /**
   * Whether the extension has begun the run. False, it waits for Production
   * Guard: a question on Stop that breaks then says so, not that the run goes
   * on. Absent, it has.
   */
  began?: boolean;
}

/**
 * Pause, resume and cancel for the run under way, on the page that started
 * it rather than only in Live Operations.
 *
 * A pause holds the run before its next object, or its next batch of
 * records: a batch already sent, or a Bulk API job already closed, runs to
 * its end. Cancel stops the run as Live Operations' does, and what it wrote
 * stays in the target org.
 */
export const SyncRunControls: React.FC<SyncRunControlsProps> = ({
  operationId,
  kind,
  began = true,
}) => {
  const { t } = useTranslation();
  const { paused, cancelRequested, pending, pause, resume, cancel } = useSyncRunControls(
    operationId,
    kind,
  );
  const [confirming, setConfirming] = useState(false);
  /** Asked once, the question stays: taken off as it closes, it would not play its way out. */
  const [asked, setAsked] = useState(false);
  const askToStop = (): void => {
    setAsked(true);
    setConfirming(true);
  };

  // A fetch that fails here is run again when Stop asks for the question.
  const writes = kind === 'run' && operationId !== null;
  useEffect(() => {
    if (!writes) return;
    loadStopQuestion().then(
      () => undefined,
      () => undefined,
    );
  }, [writes]);

  if (!operationId) return null;

  // A simulation writes nothing: "what it wrote stays in the target org"
  // was said of it all the same.
  const state = cancelRequested
    ? t(kind === 'run' ? 'sync.runControls.stopping' : 'sync.runControls.stoppingSimulation')
    : paused
      ? t('sync.runControls.pausedNote')
      : '';

  return (
    <div className="flex flex-col gap-(--sf-space-2)" data-testid="sync-run-controls">
      <div className="flex items-center gap-(--sf-space-2)">
        {kind === 'run' &&
          (paused ? (
            <Button
              variant="primary"
              size="sm"
              onClick={resume}
              disabled={pending || cancelRequested}
              focusableWhenDisabled
              data-testid="sync-resume"
            >
              {t('common.resumeRun')}
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={pause}
              disabled={pending || cancelRequested}
              focusableWhenDisabled
              data-testid="sync-pause"
            >
              {t('common.pauseRun')}
            </Button>
          ))}
        <Button
          variant="danger"
          size="sm"
          onClick={kind === 'run' ? askToStop : cancel}
          disabled={cancelRequested}
          focusableWhenDisabled
          data-testid="sync-cancel"
        >
          {kind === 'run' ? t('common.stopRun') : t('sync.runControls.cancelSimulation')}
        </Button>
      </div>
      <p
        className="text-[10px] text-text-secondary"
        role="status"
        aria-live="polite"
        data-testid="sync-run-state"
      >
        {state}
      </p>
      {asked && (
        <PartBoundary
          note={t(began ? 'errorBoundary.runGoesOn' : 'errorBoundary.runNotBegun')}
          data-testid="sync-stop-failed"
        >
          <PartSuspense fallback={null}>
            <StopQuestion
              open={confirming}
              onClose={() => setConfirming(false)}
              onConfirm={() => {
                setConfirming(false);
                cancel();
              }}
              title={t('common.stopRun')}
              description={t('sync.runControls.cancelConfirm')}
              // Stopping writes nothing: a question, not a word to type.
              confirmLabel={t('common.stopRun')}
              dismissLabel={t('common.keepRunning')}
            />
          </PartSuspense>
        </PartBoundary>
      )}
    </div>
  );
};
