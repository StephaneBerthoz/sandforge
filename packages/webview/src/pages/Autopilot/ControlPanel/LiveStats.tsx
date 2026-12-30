import React from 'react';
import { useTranslation } from 'react-i18next';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { useElapsedSince } from '../../../hooks/useElapsedSince';
import { formatDuration, uiLocale, formatNumber } from '../../../utils/formatters';
import { ProgressBar, ProgressAnnouncer } from '../../../components/ui/ProgressBar';

/** Props of {@link LiveStats}. */
export interface LiveStatsProps {
  /** The run ended at its stop, before its last object: never said finished. */
  stopped?: boolean;
}

/** Live statistics dashboard cards during execution. */
export const LiveStats: React.FC<LiveStatsProps> = ({ stopped = false }) => {
  const { t } = useTranslation();
  const liveStats = useAutopilotStore((s) => s.liveStats);
  const executionStatus = useAutopilotStore((s) => s.executionStatus);
  const finished = executionStatus === 'completed';
  // The end of a run says how long it took: until then, the time since it
  // started. It read "0ms" from its first record to its last.
  const startedAt = useAutopilotStore((s) => s.run?.startedAt ?? null);
  const sinceStart = useElapsedSince(startedAt);
  const ran = finished ? liveStats.elapsedMs : startedAt !== null ? sinceStart : undefined;
  const percent = Math.round(
    (liveStats.recordsProcessed / Math.max(liveStats.recordsTotal, 1)) * 100,
  );

  return (
    <div className="grid grid-cols-2 gap-3" data-testid="live-stats">
      {/* Records Processed */}
      <div className="flex flex-col gap-1 p-3 rounded-sm bg-(--sf-bg-primary)">
        <span className="text-[10px] uppercase tracking-wider text-text-secondary">
          {t('autopilot.control.recordsProcessed')}
        </span>
        <span className="text-lg font-bold text-text-primary">
          {liveStats.recordsProcessed.toLocaleString(uiLocale())} /{' '}
          {liveStats.recordsTotal.toLocaleString(uiLocale())}
        </span>
        <ProgressBar
          value={liveStats.recordsProcessed}
          max={Math.max(liveStats.recordsTotal, 1)}
          ariaLabel={t('autopilot.control.recordsProcessed')}
        />
      </div>

      {/* API Calls: those the run made, and the plan's, which are a guess —
          what it reads of the source and writes into the target for the rows
          the scan counted — and are said to be one, with what comes on top.
          Written "10 / 50", the guess read as the calls the run would make,
          where the review had called it an estimate. */}
      <div
        className="flex flex-col gap-1 p-3 rounded-sm bg-(--sf-bg-primary)"
        data-testid="live-stats-api-calls"
      >
        <span className="text-[10px] uppercase tracking-wider text-text-secondary">
          {t('autopilot.control.apiCalls')}
        </span>
        <span className="text-lg font-bold text-text-primary">
          {liveStats.apiCallsUsed.toLocaleString(uiLocale())}
        </span>
        <ProgressBar
          value={liveStats.apiCallsUsed}
          max={Math.max(liveStats.apiCallsEstimated, 1)}
          ariaLabel={t('autopilot.control.apiCalls')}
        />
        <span className="text-[10px] text-text-secondary">
          {t('autopilot.control.apiCallsExpected', { count: liveStats.apiCallsEstimated })}
        </span>
      </div>

      {/* Elapsed Time */}
      <div className="flex flex-col gap-1 p-3 rounded-sm bg-(--sf-bg-primary)">
        <span className="text-[10px] uppercase tracking-wider text-text-secondary">
          {t('autopilot.control.elapsed')}
        </span>
        <span className="text-lg font-bold text-text-primary" data-testid="live-stats-elapsed">
          {ran === undefined ? '—' : formatDuration(ran)}
        </span>
      </div>

      {/* Current Wave */}
      <div className="flex flex-col gap-1 p-3 rounded-sm bg-(--sf-bg-primary)">
        <span className="text-[10px] uppercase tracking-wider text-text-secondary">
          {t('autopilot.control.currentWave')}
        </span>
        <span className="text-lg font-bold text-text-primary" data-testid="live-stats-wave">
          {formatNumber(liveStats.currentWave)} / {formatNumber(liveStats.totalWaves)}
        </span>
      </div>

      {/* A run of several minutes, spoken: the bars above only redraw. This
          panel stays mounted from the first wave to the finished run. */}
      <ProgressAnnouncer
        message={
          finished
            ? t(stopped ? 'a11y.runStoppedWritten' : 'a11y.runFinished', {
                name: t('nav.autopilot'),
                written: liveStats.recordsProcessed,
                total: liveStats.recordsTotal,
              })
            : t('a11y.progressAnnouncement', { name: t('nav.autopilot'), percent })
        }
        immediate={finished}
        testId="autopilot-progress-status"
      />
    </div>
  );
};
