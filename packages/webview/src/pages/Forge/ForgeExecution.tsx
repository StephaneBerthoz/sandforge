import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useFileSave } from '../../hooks/useFileSave';
import { useOutcomeFocus, useWorkFocus } from '../../hooks/useOutcomeFocus';
import { useTranslation } from 'react-i18next';
import { m } from 'framer-motion';
import {
  AlertTriangle,
  ArrowLeft,
  FastForward,
  FileText,
  FlaskConical,
  Info,
  Pause,
  Play,
  Square,
  Flame,
} from 'lucide-react';
import { SplitView } from '../../components/ui/SplitView';
import { LiveGraph } from '../../components/graph/lazyGraph';
import type { ForgeGraph as SharedForgeGraph, RunPauseAsked } from '@sandforge/shared';
import { LogStream } from '../../components/ui/LogStream';
import type { LogFilter } from '../../components/ui/LogStream';
import { KPICard } from '../../components/ui/KPICard';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { ProgressAnnouncer, ProgressBar } from '../../components/ui/ProgressBar';
import {
  forgeLogEntry,
  runElapsedSeconds,
  settledPercent,
  useForgeStore,
} from '../../stores/useForgeStore';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { slideUp, staggerContainer } from '../../motion/presets';
import { cn } from '../../theme';
import { useHintNotSaid } from '../../hooks/useHintWords';
import { formatElapsed, formatNumber } from '../../utils/formatters';
import { operationText } from '../../utils/operationWords';
import { forgeGraphIsLarge, useForgeObjectsView } from '../../stores/useForgeViewStore';
import { estimatedApiCallsOf } from './forgeApiCalls';
import { translateError } from '@sandforge/shared';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { ForgeCallsAwaited } from './ForgeCallsAwaited';
import { ForgeSamplingProgress } from './ForgeSamplingProgress';
import { ForgeExecutionTable } from './ForgeExecutionTable';
import { ForgeViewToggle } from './ForgeViewToggle';
import { clonesWholeOrg } from './forgeRunConfig';
import { stoppedRunWords } from './stoppedRunWords';
import { OptOutsLeft, OrgClassificationNotes, PersonObjectsTaken } from './OrgClassificationNotes';
import { TemplateSetAsideNote } from './TemplateSetAsideNote';
import { LeftOutByYou } from './LeftOutByYou';
import { useRefusalText } from '../../hooks/useRefusalText';
import { withColon } from '../../i18n/typography';

/**
 * What the top bar says: that the run is forging, or held paused; that it is
 * stopping, once an abort was asked for and the run has not answered; that it
 * stopped, once an error ended it; or, once every object on the graph has
 * settled and the run has not answered, that it is finishing.
 */
type ShownStatus = 'forging' | 'paused' | 'finishing' | 'stopping' | 'stopped';

/** Maps the shown status to the i18n key. */
const STATUS_KEYS: Record<ShownStatus, string> = {
  forging: 'forgeRun.forging',
  paused: 'forgeRun.paused',
  finishing: 'forgeRun.finishing',
  stopping: 'forgeRun.stopping',
  stopped: 'forgeRun.stopped',
};

/**
 * How long an abort waits for the run's answer before the screen says it has
 * not come and offers the way back to the start. A run stops once the step
 * under way is done — a batch, a query — which usually takes seconds.
 */
export const STOP_ANSWER_WAIT_MS = 60_000;

/**
 * The refusals of a run that never started which the interface says whole by
 * their code: the host's English words above them said the same thing twice,
 * after "The run stopped before its end".
 */
const SAID_BY_THEIR_CODE: ReadonlySet<string> = new Set(['DUPLICATE', 'FORGE_RUNNING']);

/**
 * Forge execution mission-control view.
 *
 * Displays real-time graph progress, log stream, KPI counters,
 * and pause/abort controls during a forge operation.
 */
export const ForgeExecution: React.FC = () => {
  const { save } = useFileSave();
  const { t } = useTranslation();
  const sayLine = useCallback((line: string) => operationText(t, line), [t]);

  // The run's progress, its log, its error, its clock, its pause and the
  // abort asked of it are the store's: they go on while this screen is away,
  // and are here when it comes back.
  const graph = useForgeStore((s) => s.graph);
  const logs = useForgeStore((s) => s.logs);
  const runError = useForgeStore((s) => s.runError);
  const runErrorSaid = useRefusalText(runError?.message);
  const targetOrgId = useForgeStore((s) => s.config?.targetOrgId);
  const anonymizes = useForgeStore((s) => s.config?.anonymizePII === true);
  const runClock = useForgeStore((s) => s.runClock);
  const stopRequestedAt = useForgeStore((s) => s.stopRequestedAt);
  const apiCallsSoFar = useForgeStore((s) => s.apiCallsSoFar);
  const fileUnderWay = useForgeStore((s) => s.fileUnderWay);
  const addLog = useForgeStore((s) => s.addLog);
  const pauseRun = useForgeStore((s) => s.pauseRun);
  const resumeRun = useForgeStore((s) => s.resumeRun);
  const requestStop = useForgeStore((s) => s.requestStop);
  const showStoppedRun = useForgeStore((s) => s.showStoppedRun);
  const reviewAgain = useForgeStore((s) => s.reviewAgain);
  const leaveStoppingRun = useForgeStore((s) => s.leaveStoppingRun);
  /** Whether the run was started by Clone directly, with no stop on Review. */
  const reviewSkipped = useForgeStore((s) => s.reviewSkipped);
  /** Whether the run is a simulation, which writes nothing. */
  const simulation = useForgeStore((s) => s.simulation);
  /**
   * The run's objects as a graph or as a table: each progress event redraws
   * the whole graph, which past a few dozen objects takes longer than the time
   * between two events (see FORGE_GRAPH_MAX_OBJECTS). A large graph, a clone
   * of the whole org's among them, is listed unless the graph is picked on
   * one, with a word of how slow it is to draw (FORGE_GRAPH_SLOW_OBJECTS).
   */
  const wholeOrg = useForgeStore((s) => clonesWholeOrg(s.config));
  const objectCount = graph?.nodes.length ?? 0;
  const view = useForgeObjectsView(objectCount, wholeOrg);
  const largeGraph = forgeGraphIsLarge(objectCount, wholeOrg);
  /** Whether an error ended the run: nothing is left to pause or abort. */
  const stopped = Boolean(runError);
  /**
   * What the error that ended the run means and what to do about it, as the
   * results say it of a record's error: the platform's code and its English
   * words, shown alone, said neither, in any language. A refusal of the run
   * before it started is read by its code, its message having none; one the
   * page already words by its code says what to do itself.
   */
  const readHint = useMemo(() => {
    if (!runError || runError.cancelled) return null;
    return translateError(runError.message, { code: runError.code, module: 'forge' });
  }, [runError]);
  const runErrorHint = useHintNotSaid(readHint, runError?.message ?? '');
  /** Whether an abort was asked for and the run has not answered: it stops once its step is done. */
  const stopping = !stopped && stopRequestedAt !== null;
  const statusLine = useWorkFocus<HTMLSpanElement>(
    stopped ? null : stopping ? 'stopping' : 'running',
  );
  const errorCard = useOutcomeFocus<HTMLDivElement>(runError);
  /** Whether the run is held paused: its clock stands still until it is resumed. */
  const isPaused = runClock !== null && runClock.pausedSince !== null && runClock.endedAt === null;

  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [showAbortConfirm, setShowAbortConfirm] = useState(false);

  // ---- An abort the run does not answer ----
  // STOPPING... had no way out: a run whose answer never came held the screen
  // until the panel was closed. Once the wait is over, the screen says so and
  // offers the way back to the start. Measured from when the abort was asked,
  // which the store keeps, so the screen left and come back to does not wait
  // again; and apart from the run's clock, which stands still on a run
  // aborted while paused.
  const [stopWaitedOut, setStopWaitedOut] = useState<number | null>(() =>
    stopRequestedAt !== null && Date.now() - stopRequestedAt >= STOP_ANSWER_WAIT_MS
      ? stopRequestedAt
      : null,
  );
  useEffect(() => {
    if (stopRequestedAt === null) return;
    const timer = setTimeout(
      () => setStopWaitedOut(stopRequestedAt),
      Math.max(0, stopRequestedAt + STOP_ANSWER_WAIT_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [stopRequestedAt]);
  /** Whether the abort has waited its time for an answer that has not come. */
  const stopUnanswered = stopping && stopWaitedOut === stopRequestedAt;

  // ---- Timer ----
  // Read off the run's clock at each tick: counted by the screen, it started
  // again at 0:00 each time the screen came back.
  const [now, setNow] = useState(() => Date.now());
  const ticking = runClock !== null && runClock.endedAt === null && runClock.pausedSince === null;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  const elapsed = runClock ? runElapsedSeconds(runClock, now) : 0;

  // ---- Node KPIs (memoized to avoid redundant .filter() on every render) ----
  const kpis = useMemo(() => {
    const nodeList = graph?.nodes ?? [];
    const total = nodeList.length;
    const done = nodeList.filter((n) => n.status === 'done').length;
    const running = nodeList.filter(
      (n) => n.status === 'running' || n.status === 'scanning',
    ).length;
    const queued = nodeList.filter((n) => n.status === 'idle').length;
    const failed = nodeList.filter((n) => n.status === 'error').length;
    const skipped = nodeList.filter((n) => n.status === 'skipped').length;
    // Stopped while it was read or written, by a cancel or by the error the
    // run ended on: counted as done, it made the
    // tiles and the bar say the run had gone through it. It is not settled.
    const stopped = nodeList.filter((n) => n.status === 'stopped').length;
    // Discovery's, said to be an estimate, until the run's progress counts the
    // calls it has made (`apiCallsSoFar`); its answer says them all
    // (`ForgeResults`).
    const apiCalls = estimatedApiCallsOf(nodeList);
    // A skipped or failed node is finished with, and counts toward the bar,
    // measured as the store measures where a run stopped: the two agree.
    const settled = done + failed + skipped;
    const progress = settledPercent(nodeList);
    return { total, done, running, queued, failed, skipped, stopped, settled, apiCalls, progress };
  }, [graph]);

  /*
   * Every object on the graph has settled while the run goes on: it is
   * finishing. Its last steps come after its last object — the lookups filled
   * in last, the files, the statuses given back, reading back when the target
   * dated its writes — and its answer says what the whole run did. This screen
   * used to leave for the results as soon as the last object settled: the
   * answer came after it had gone, and the results were shown without it. It
   * stays until the answer takes the page to them, or its error says why it
   * stopped. `forge:progress` alone cannot close the run: on a backend failure
   * it simply stops arriving, and no node reaches a terminal status.
   */
  const finishing =
    !stopped && !stopping && !isPaused && kpis.total > 0 && kpis.settled === kpis.total;
  /** The file the run is copying, while nothing holds it or stops it. */
  const copying = stopped || stopping || isPaused ? null : fileUnderWay;
  const shownStatus: ShownStatus = stopped
    ? 'stopped'
    : stopping
      ? 'stopping'
      : isPaused
        ? 'paused'
        : finishing
          ? 'finishing'
          : 'forging';

  /*
   * Time remaining, from the rate the run has achieved so far.
   *
   * Measured on the nodes that have settled, not on the ones that succeeded:
   * with `done` alone, a run whose skipped nodes were half the graph divided
   * the elapsed time by half the work and doubled its own estimate. It is still
   * a per-node estimate, so it moves in steps rather than smoothly.
   */
  const etaSeconds = useMemo(() => {
    if (kpis.settled === 0 || kpis.total === 0) return null;
    const avgTimePerNode = elapsed / kpis.settled;
    const remaining = kpis.total - kpis.settled;
    return Math.round(avgTimePerNode * remaining);
  }, [elapsed, kpis.settled, kpis.total]);

  // ---- Pause / Abort handlers ----
  const handlePauseToggle = useCallback(() => {
    if (isPaused) resumeRun();
    else pauseRun();
    // Read now, not at the next tick: the clock stands where the pause left it.
    setNow(Date.now());
    // Routed through the broker: the envelope is mandatory since 1.5.0. It
    // names the run on screen, as Stop does, and no other run is held for it.
    const requestId = useForgeStore.getState().executionRequestId;
    sendBridgeMessage<RunPauseAsked>(
      isPaused ? 'forge:resume' : 'forge:pause',
      requestId === null ? {} : { requestId },
    );
  }, [isPaused, pauseRun, resumeRun]);

  const handleAbort = useCallback(() => {
    setShowAbortConfirm(true);
  }, []);

  /*
   * The screen stays until the run answers: it stops once the step under way
   * is done, and its answer says what it wrote. It used to leave for the input
   * screen at once, and the answer — the records the run had left in the
   * target, and the way to see them — came to no screen at all.
   */
  const handleAbortConfirm = useCallback(() => {
    setShowAbortConfirm(false);
    requestStop();
    addLog(forgeLogEntry('warn', t('forgeRun.aborted')));
    // Routed through the broker: the envelope is mandatory since 1.5.0. The
    // stop names the run on screen by its request: one that named nothing
    // stopped every Forge operation of the window, the discovery of another
    // panel with it — or, Production Guard still asking, a run of another
    // panel already writing.
    const requestId = useForgeStore.getState().executionRequestId;
    if (requestId === null) sendBridgeMessage('forge:abort');
    else sendBridgeMessage<{ requestId: string }>('forge:abort', { requestId });
  }, [t, addLog, requestStop]);

  const leftByTheRun = runError?.stoppedRun ? stoppedRunWords(t, runError.stoppedRun) : '';

  return (
    <div data-testid="forge-execution" className="flex flex-col gap-4 h-full">
      {/* The run's error used to go to the log alone, with Pause and Abort
          left disabled and no way off the screen. Said here with what the
          run had written, when the error says, and the way on: the results
          of what it wrote, or the Review it was started from. */}
      {/* A run the user cancelled is said as cancelled, in the neutral
          colour, not as an error the abort's words would name. */}
      {runError && (
        <m.div
          ref={errorCard}
          tabIndex={-1}
          variants={slideUp}
          initial="hidden"
          animate="visible"
          role={runError.cancelled ? 'status' : 'alert'}
          data-testid="forge-execution-error"
          data-cancelled={runError.cancelled ? 'true' : undefined}
          className={cn(
            'flex items-start gap-2 rounded-md border px-3 py-2 text-xs text-text-primary focus:outline-hidden',
            runError.cancelled
              ? 'border-subtle bg-surface-1'
              : 'border-status-error/40 bg-status-error/10',
          )}
        >
          {runError.cancelled ? (
            <Info size={14} className="mt-0.5 shrink-0 text-text-secondary" />
          ) : (
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-status-error" />
          )}
          <div className="flex flex-1 flex-col gap-1">
            {!(runErrorHint && SAID_BY_THEIR_CODE.has(runError.code ?? '')) && (
              <p data-testid="forge-execution-error-message">
                {runError.cancelled
                  ? t('forgeRun.runCancelled')
                  : t('forgeRun.runStoppedOn', { message: runErrorSaid })}
              </p>
            )}
            {runErrorHint && <ErrorExplanation hint={runErrorHint} />}
            {leftByTheRun && <p data-testid="forge-execution-error-written">{leftByTheRun}</p>}
            {/* Stopped once the checkpoint it took first was through, with no
                entry to say what became of it: deleted, or kept for what the
                run may have written. */}
            <RewindBeforeRun
              checkpoint={runError.checkpoint}
              orgId={targetOrgId}
              beside="run"
              compact
              testId="forge-execution-checkpoint"
            />
          </div>
          {runError.stoppedRun ? (
            <Button
              variant="secondary"
              size="sm"
              data-testid="forge-execution-see-stopped"
              onClick={showStoppedRun}
              icon={<FileText size={12} />}
            >
              {t('forgeRun.seeStoppedRun')}
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              data-testid="forge-execution-back-to-review"
              onClick={reviewAgain}
              icon={<ArrowLeft size={12} />}
            >
              {t('forgeRun.backToReview')}
            </Button>
          )}
        </m.div>
      )}

      {/* A run Clone directly started went from its discovery to here with
          no stop on the graph or on Review, where the metadata diff and the
          read of the target's automation run. */}
      {reviewSkipped && (
        <p
          data-testid="forge-execution-review-skipped"
          className="flex items-start gap-2 rounded-md border border-subtle bg-surface-1 px-3 py-2 text-xs text-text-secondary"
        >
          <FastForward size={14} className="mt-0.5 shrink-0 text-hue-forge" />
          {t('forgeRun.direct.reviewSkipped')}
        </p>
      )}
      {/* What Review would have said of the objects left out, of the template
          it was started from, and of the fields the source org classifies. */}
      {reviewSkipped && <LeftOutByYou />}
      {reviewSkipped && <TemplateSetAsideNote />}
      {reviewSkipped && <OrgClassificationNotes graph={graph} />}
      {reviewSkipped && anonymizes && <OptOutsLeft graph={graph} />}
      {reviewSkipped && anonymizes && <PersonObjectsTaken graph={graph} />}

      {/* A simulation goes through every stage a real run does and writes
          nothing: said before a single count, which is otherwise a real run's. */}
      {simulation && (
        <p
          data-testid="forge-execution-simulation"
          className="flex items-start gap-2 rounded-md border border-subtle bg-surface-1 px-3 py-2 text-xs text-text-secondary"
        >
          <FlaskConical size={14} className="mt-0.5 shrink-0 text-hue-forge" />
          {t('forgeRun.simulation.running')}
        </p>
      )}

      {/* Drawing a sample's plan reads the source for minutes before any
          object is written: where it stands, until the first object reports. */}
      <ForgeSamplingProgress />

      {/* A run taken up looks for the calls it had under way before it writes,
          and waits for those its target may still be running. */}
      <ForgeCallsAwaited />

      {/* ---- Top bar: progress, timer, status ---- */}
      <m.div variants={slideUp} initial="hidden" animate="visible" className="space-y-2">
        <div className="flex items-center justify-between text-sm">
          <span className="flex items-center gap-2 font-bold text-hue-forge">
            <Flame size={16} />
            <span
              ref={statusLine}
              tabIndex={-1}
              className="focus:outline-hidden"
              data-testid="forge-execution-status"
            >
              {t(STATUS_KEYS[shownStatus])}
            </span>
          </span>
          <span className="flex items-center gap-3 text-text-secondary tabular-nums">
            <span data-testid="forge-execution-timer">
              {withColon(t('forgeRun.elapsed'))} {formatElapsed(elapsed)}
            </span>
            {/* Measured on the objects, it has nothing left to count once they
                have all settled — it read 0:00 while the run went on — and no
                time is left to a run that stopped, or is stopping. */}
            {!finishing && !stopped && !stopping && (
              <span data-testid="forge-execution-eta" className="text-hue-forge">
                {withColon(t('forgeRun.eta'))}{' '}
                {etaSeconds !== null ? formatElapsed(etaSeconds) : t('forgeRun.etaCalculating')}
              </span>
            )}
          </span>
        </div>
        <div data-testid="forge-execution-progress">
          <ProgressBar
            value={kpis.progress}
            ariaLabel={t('a11y.runProgress', { name: t('nav.forge') })}
            barClassName="bg-forge"
          />
        </div>
        {/* The files come after the last object, and may take the longest:
            "every object has settled" alone read as a run that hung. */}
        {copying && (
          <p className="text-xs text-text-secondary" data-testid="forge-execution-files">
            {t('forgeRun.copyingFiles')}{' '}
            {copying.of === undefined
              ? t('forgeRun.fileUnderWay', { at: formatNumber(copying.at) })
              : t('forgeRun.fileUnderWayOf', {
                  at: formatNumber(copying.at),
                  total: formatNumber(copying.of),
                  left: formatNumber(copying.of - copying.at),
                })}
          </p>
        )}
        {finishing && !copying && (
          <p className="text-xs text-text-secondary" data-testid="forge-execution-finishing">
            {t('forgeRun.finishingNote')}
          </p>
        )}
        {stopping && !stopUnanswered && (
          <p className="text-xs text-text-secondary" data-testid="forge-execution-stopping">
            {t('forgeRun.stoppingNote')}
          </p>
        )}
        {/* The run lands in the recent runs if it answers later: the input
            screen reads them again whenever a run ends. */}
        {stopUnanswered && (
          <div
            data-testid="forge-execution-stop-unanswered"
            className="flex items-start gap-2 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-status-warning" />
            <p className="flex-1">{t('forgeRun.stopUnanswered')}</p>
            <Button
              variant="secondary"
              size="sm"
              data-testid="forge-execution-leave"
              onClick={leaveStoppingRun}
              icon={<ArrowLeft size={12} />}
            >
              {t('forgeRun.backToStart')}
            </Button>
          </div>
        )}
        <ProgressAnnouncer
          message={
            stopped
              ? ''
              : stopUnanswered
                ? t('forgeRun.stopUnanswered')
                : stopping
                  ? t('forgeRun.stoppingNote')
                  : copying
                    ? t('forgeRun.copyingFiles')
                    : finishing
                      ? t('forgeRun.finishingNote')
                      : t('a11y.progressAnnouncement', {
                          name: t('nav.forge'),
                          percent: kpis.progress,
                        })
          }
          // Said at once: at 100% the bar would otherwise be heard as the end,
          // and an abort as nothing at all. A stopped run is said by the page,
          // where it stopped, and by the alert above, why: its last
          // percentage, said again from here as the screen came back, told
          // nothing more. A finished run is said by the results.
          immediate={copying !== null || finishing || stopping || stopped}
          testId="forge-progress-status"
        />
      </m.div>

      {/* ---- Middle: SplitView (graph or table + logs) ---- */}
      {graph && (
        <div className="flex items-center gap-2">
          <ForgeViewToggle view={view} large={largeGraph} objectCount={objectCount} />
        </div>
      )}
      {/* A height of its own, as the discovery graph has: under a minimum
          alone, the graph took the height of the log beside it. */}
      <div className="h-[60vh] min-h-[300px]">
        <SplitView
          ratio="60/40"
          left={
            graph ? (
              view === 'graph' ? (
                <LiveGraph graph={graph as unknown as SharedForgeGraph} className="h-full" />
              ) : (
                <ForgeExecutionTable className="h-full" />
              )
            ) : (
              <div className="flex h-full items-center justify-center text-text-secondary">
                {t('common.noData')}
              </div>
            )
          }
          right={
            <div className="flex flex-col h-full">
              <div className="flex gap-1 px-2 py-1" data-testid="log-filter-bar">
                <button
                  type="button"
                  data-testid="log-filter-all"
                  aria-pressed={logFilter === 'all'}
                  onClick={() => setLogFilter('all')}
                  className={cn(
                    'px-2 py-0.5 text-xs rounded-sm transition-colors',
                    logFilter === 'all'
                      ? 'bg-hue-forge text-(--sf-bg-primary) font-semibold'
                      : 'text-text-secondary hover:text-text-primary',
                  )}
                >
                  {t('forgeRun.logFilterAll')}
                </button>
                <button
                  type="button"
                  data-testid="log-filter-errors"
                  aria-pressed={logFilter === 'error'}
                  onClick={() => setLogFilter('error')}
                  className={cn(
                    'px-2 py-0.5 text-xs rounded-sm transition-colors',
                    logFilter === 'error'
                      ? 'bg-hue-forge text-(--sf-bg-primary) font-semibold'
                      : 'text-text-secondary hover:text-text-primary',
                  )}
                >
                  {t('forgeRun.logFilterErrors')}
                </button>
                <button
                  type="button"
                  data-testid="log-filter-warnings"
                  aria-pressed={logFilter === 'warn'}
                  onClick={() => setLogFilter('warn')}
                  className={cn(
                    'px-2 py-0.5 text-xs rounded-sm transition-colors',
                    logFilter === 'warn'
                      ? 'bg-hue-forge text-(--sf-bg-primary) font-semibold'
                      : 'text-text-secondary hover:text-text-primary',
                  )}
                >
                  {t('forgeRun.logFilterWarnings')}
                </button>
              </div>
              <LogStream
                onExport={save}
                entries={logs}
                say={sayLine}
                filter={logFilter}
                hideFilterBar
                announceErrors
                className="flex-1"
              />
            </div>
          }
        />
      </div>

      {/* ---- Bottom: KPIs + Controls ---- */}
      <m.div
        variants={staggerContainer}
        initial="hidden"
        animate="visible"
        className="space-y-3"
        data-testid="forge-execution-controls"
      >
        {/* KPI row */}
        <div
          className={cn(
            'grid grid-cols-2 sm:grid-cols-3 gap-3',
            kpis.stopped > 0 ? 'lg:grid-cols-6' : 'lg:grid-cols-5',
          )}
        >
          <KPICard icon="check" label={t('forgeRun.done')} value={kpis.done} variant="success" />
          <KPICard
            icon="sync"
            label={t('forgeRun.running')}
            value={kpis.running}
            variant="default"
          />
          {/* Nothing waits its turn once the run has ended. */}
          <KPICard
            icon="clock"
            label={t(stopped ? 'forgeRun.nodeStatus.idle' : 'forgeRun.queued')}
            value={kpis.queued}
            variant="warning"
          />
          <KPICard icon="error" label={t('forgeRun.failed')} value={kpis.failed} variant="error" />
          {/* Only a run that ended before its end stops a node while it is
              written: a tile reading zero on every other run would be noise. */}
          {kpis.stopped > 0 && (
            <KPICard
              icon="debug-stop"
              label={t('forgeRun.stoppedObjects')}
              value={kpis.stopped}
              variant="warning"
            />
          )}
          {/* The calls the run has made so far, once its progress counts
              them; until the first count comes, discovery's estimate for the
              whole run, said to be one. */}
          <KPICard
            icon="zap"
            label={t(
              apiCallsSoFar === null ? 'forgeRun.apiCallsEstimated' : 'forgeRun.apiCallsSoFar',
            )}
            value={apiCallsSoFar ?? kpis.apiCalls ?? '—'}
            variant="default"
          />
        </div>
      </m.div>

      {/* Control buttons: a run that stopped has nothing left to pause or
          stop, and its way on is with its error, above; one that is
          stopping has nothing left to do but answer. They stay at the
          bottom of the panel as the screen scrolls: under the graph's fixed
          height and the counters, Stop the run sat below the fold of a
          720-pixel panel while the run was writing. */}
      {!stopped && (
        <div
          data-testid="forge-execution-buttons"
          className="sticky bottom-0 z-10 flex items-center gap-3 bg-(--sf-bg-primary) py-2"
        >
          <Button
            variant="secondary"
            size="md"
            icon={isPaused ? <Play size={14} /> : <Pause size={14} />}
            onClick={handlePauseToggle}
            disabled={stopping}
            focusableWhenDisabled
            data-testid="forge-pause-button"
          >
            {isPaused ? t('forgeRun.resume') : t('forgeRun.pause')}
          </Button>
          <Button
            variant="danger"
            size="md"
            icon={<Square size={14} />}
            onClick={handleAbort}
            disabled={stopping}
            focusableWhenDisabled
            data-testid="forge-abort-button"
          >
            {/* Named as its confirmation names it: it said Abort, the
                question Stop the run, and Frozen's load Cancel run. */}
            {t('common.stopRun')}
          </Button>
        </div>
      )}

      <DangerConfirm
        open={showAbortConfirm}
        onClose={() => setShowAbortConfirm(false)}
        onConfirm={handleAbortConfirm}
        title={t('common.stopRun')}
        description={t('forgeRun.abortConfirm')}
        // Stopping writes nothing: a question, not a word to type.
        confirmLabel={t('common.stopRun')}
        dismissLabel={t('common.keepRunning')}
      />
    </div>
  );
};
