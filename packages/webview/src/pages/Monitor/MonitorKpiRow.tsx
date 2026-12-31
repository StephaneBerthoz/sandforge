import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiLimit, TrendData } from '@sandforge/shared';
import { KPICard } from '../../components/ui/KPICard';
import { HealthGauge } from './HealthGauge';
import type { OrgHealthStatus } from './HealthCheckPanel';
import { PanelOverlay } from './PanelOverlay';
import { usageVariant } from './monitorUtils';
import { formatNumber, formatSizeMB } from '../../utils/formatters';

/** Props for the MonitorKpiRow section. */
export interface MonitorKpiRowProps {
  /**
   * The Org Health Check of the last refresh: its score is the dashboard's
   * one health score. Undefined when the refresh sent none.
   */
  orgHealthStatus: OrgHealthStatus | undefined;
  /** DailyApiRequests limit detail. */
  apiLimit: ApiLimit;
  /** DataStorageMB limit detail. */
  storageLimit: ApiLimit;
  /** FileStorageMB limit detail. */
  fileStorageLimit: ApiLimit;
  /** Raw trends record keyed by limit name (drives limit warnings). */
  trends: Record<string, TrendData>;
  /** Number of active or acknowledged alerts. */
  activeAlertsCount: number;
  /** Whether a background refresh is in progress. */
  isRefreshing: boolean;
}

/** Renders the "~Xh to limit" warning for a trend, if a prediction exists. */
function limitWarning(
  t: ReturnType<typeof useTranslation>['t'],
  limitName: string,
  trends: Record<string, TrendData>,
): string | undefined {
  const predicted = trends[limitName]?.predictedTimeToLimit;
  if (!predicted) return undefined;
  return t('monitor.limitReachedIn', {
    defaultValue: 'Limit reached in ~{{hours}}h',
    hours: Math.round(predicted),
  });
}

/**
 * KPI row: health score tile + API/storage/alerts KPI cards.
 * Memoized — re-renders only when its own slice of monitor data changes.
 */
export const MonitorKpiRow: React.FC<MonitorKpiRowProps> = React.memo(
  ({
    orgHealthStatus,
    apiLimit,
    storageLimit,
    fileStorageLimit,
    trends,
    activeAlertsCount,
    isRefreshing,
  }) => {
    const { t } = useTranslation();

    const apiUsed = apiLimit.max - apiLimit.remaining;
    const storageUsedMB = storageLimit.max - storageLimit.remaining;
    const fileStorageUsedMB = fileStorageLimit.max - fileStorageLimit.remaining;

    const apiWarning = limitWarning(t, 'DailyApiRequests', trends);
    const storageWarning = limitWarning(t, 'DataStorageMB', trends);
    const fileStorageWarning = limitWarning(t, 'FileStorageMB', trends);

    return (
      <PanelOverlay isRefreshing={isRefreshing}>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3" data-testid="kpi-row">
          {/* Health: the Org Health Check's score, the page's one. A second
              score sat here, which weighed the org's custom objects and Apex
              classes and gave 100 when it had read nothing; an org none of
              whose signals could be read is said not read, not drawn. */}
          <div
            className="rounded-lg border border-subtle bg-surface-1 p-4 flex flex-col items-center justify-center gap-1"
            data-testid="monitor-health-tile"
          >
            {orgHealthStatus &&
            typeof orgHealthStatus.score === 'number' &&
            orgHealthStatus.overall !== 'unknown' ? (
              <HealthGauge
                value={orgHealthStatus.score}
                status={orgHealthStatus.overall}
                label={t(`monitor.healthCheck.overall.${orgHealthStatus.overall}`)}
                size={100}
              />
            ) : (
              <span
                className="text-sm font-semibold text-text-primary text-center"
                data-testid="health-not-read"
              >
                {t('monitor.healthNotRead')}
              </span>
            )}
            <span className="text-xs text-text-secondary">
              {t('monitor.health', 'Health Score')}
            </span>
          </div>

          {/* API calls, over the rolling 24 hours Salesforce counts them in:
              "Today" beside a countdown to midnight Pacific said they reset
              then, and nothing does. */}
          <KPICard
            icon="zap"
            label={t('monitor.apiCalls')}
            value={formatNumber(apiUsed)}
            subtitle={`/ ${formatNumber(apiLimit.max)}`}
            hint={t('monitor.apiCallsHint')}
            progress={apiLimit.usedPercent}
            variant={usageVariant(apiLimit.usedPercent)}
            trendWarning={apiWarning}
          />

          {/* Storage */}
          <KPICard
            icon="database"
            label={t('monitor.dataStorage', 'Data Storage')}
            value={formatSizeMB(storageUsedMB)}
            subtitle={`/ ${formatSizeMB(storageLimit.max)}`}
            progress={storageLimit.usedPercent}
            variant={usageVariant(storageLimit.usedPercent)}
            trendWarning={storageWarning}
          />

          {/* File Storage */}
          <KPICard
            icon="database"
            label={t('monitor.fileStorage', 'File Storage')}
            value={formatSizeMB(fileStorageUsedMB)}
            subtitle={`/ ${formatSizeMB(fileStorageLimit.max)}`}
            progress={fileStorageLimit.usedPercent}
            variant={usageVariant(fileStorageLimit.usedPercent)}
            trendWarning={fileStorageWarning}
          />

          {/* Alerts */}
          <KPICard
            icon="bell"
            label={t('monitor.alerts', 'Alerts')}
            value={activeAlertsCount}
            subtitle={t('monitor.alertsCount', { count: activeAlertsCount })}
            variant={activeAlertsCount > 0 ? 'warning' : 'default'}
          />
        </div>
      </PanelOverlay>
    );
  },
);

MonitorKpiRow.displayName = 'MonitorKpiRow';
