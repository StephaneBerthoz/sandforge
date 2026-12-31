import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, CheckCircle, Eye, EyeOff, ChevronDown } from 'lucide-react';
import type { AlertInstance, AlertStatus, AlertSeverity } from '@sandforge/shared';
import { cn } from '../../theme';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import type { BadgeVariant } from '../../components/ui/Badge';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { dateTimeFormat, formatPercent, formatStoredDate, uiLocale } from '../../utils/formatters';
import { alertWords } from '../../utils/limitAlerts';
import { ALERT_SEVERITY_KEYS, ALERT_STATUS_KEYS } from './monitorUtils';
import { withColon } from '../../i18n/typography';

/** Payload returned by monitor:alerts:result (includes history). */
interface AlertsWithHistoryPayload {
  alerts: AlertInstance[];
  history: AlertInstance[];
}

/** AlertHistoryPanel component props. */
export interface AlertHistoryPanelProps {
  /** Pre-fetched alert history. When provided, skips the bridge query. */
  history?: AlertInstance[];
  /** Additional CSS class names. */
  className?: string;
}

/** Maximum number of history entries to display initially. */
const INITIAL_DISPLAY_LIMIT = 100;

/** Map alert status to badge variant. */
function statusBadgeVariant(status: AlertStatus): BadgeVariant {
  switch (status) {
    case 'active':
      return 'error';
    case 'acknowledged':
      return 'warning';
    case 'resolved':
      return 'success';
    case 'dismissed':
      return 'default';
  }
}

/** Map alert severity to badge variant. */
function severityBadgeVariant(severity: AlertSeverity): BadgeVariant {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'warning':
      return 'warning';
    case 'info':
      return 'info';
  }
}

/** Status icon for the timeline. */
function StatusIcon({ status }: { status: AlertStatus }): React.ReactElement {
  switch (status) {
    case 'active':
      return (
        <span className="relative flex h-3 w-3" data-testid="status-icon-active">
          <span className="absolute inline-flex h-full w-full rounded-full bg-status-error opacity-75 animate-ping" />
          <span className="relative inline-flex h-3 w-3 rounded-full bg-status-error" />
        </span>
      );
    case 'acknowledged':
      return <Eye className="h-3.5 w-3.5 text-status-warning" />;
    case 'resolved':
      return <CheckCircle className="h-3.5 w-3.5 text-status-success" />;
    case 'dismissed':
      return <EyeOff className="h-3.5 w-3.5 text-text-secondary" />;
  }
}

/** Time formatter for timestamps, in the interface language. */
const timeFmt = (): Intl.DateTimeFormat => dateTimeFormat({ hour: '2-digit', minute: '2-digit' });

/**
 * Group alerts by their date, written in `locale` (medium date); an alert whose
 * stored time is not a date goes under `unknown`. Formatting that time threw
 * "Invalid time value", and the history did not render.
 */
function groupByDate(
  alerts: AlertInstance[],
  locale: string,
  unknown: string,
): Map<string, AlertInstance[]> {
  const groups = new Map<string, AlertInstance[]>();
  for (const alert of alerts) {
    const dateKey =
      formatStoredDate(alert.triggeredAt, dateTimeFormat({ dateStyle: 'medium' }, locale).format) ??
      unknown;
    const group = groups.get(dateKey);
    if (group) {
      group.push(alert);
    } else {
      groups.set(dateKey, [alert]);
    }
  }
  return groups;
}

/**
 * Panel displaying the full alert history as a timeline.
 *
 * Shows triggered, acknowledged, resolved, and dismissed alerts
 * grouped by date with status badges and timestamps.
 */
export const AlertHistoryPanel: React.FC<AlertHistoryPanelProps> = ({
  history: historyProp,
  className,
}) => {
  const { t } = useTranslation();
  const [displayLimit, setDisplayLimit] = useState(INITIAL_DISPLAY_LIMIT);

  const alertsQuery = useBridgeQuery<AlertsWithHistoryPayload>('monitor:alerts', undefined, {
    responseType: 'monitor:alerts:result',
    skip: historyProp !== undefined,
  });

  const history = useMemo(
    () => historyProp ?? alertsQuery.data?.history ?? [],
    [historyProp, alertsQuery.data?.history],
  );

  /** Sorted history descending by triggeredAt. */
  const sortedHistory = useMemo(
    () =>
      [...history].sort(
        (a, b) => new Date(b.triggeredAt).getTime() - new Date(a.triggeredAt).getTime(),
      ),
    [history],
  );

  /** Visible entries capped at displayLimit. */
  const visibleEntries = useMemo(
    () => sortedHistory.slice(0, displayLimit),
    [sortedHistory, displayLimit],
  );

  const locale = uiLocale();
  /** Grouped by date for the timeline display. */
  const unknownDate = t('common.dateUnknown');
  const dateGroups = useMemo(
    () => groupByDate(visibleEntries, locale, unknownDate),
    [visibleEntries, locale, unknownDate],
  );

  const hasMore = sortedHistory.length > displayLimit;

  return (
    <Card
      className={cn('border-0 bg-transparent shadow-none', className)}
      data-testid="alert-history-panel"
    >
      <CardHeader
        title={t('monitor.alertHistory', 'Alert History')}
        subtitle={t('monitor.alertHistoryCount', {
          count: history.length,
          defaultValue: '{{count}} events',
        })}
        action={
          <div className="flex items-center gap-1 text-xs text-text-secondary">
            <Clock className="h-3 w-3" />
            <span>{t('monitor.alertHistoryTimeline', 'Timeline')}</span>
          </div>
        }
      />
      <CardBody
        className="flex flex-col gap-3 max-h-96 overflow-y-auto"
        data-testid="alert-history-body"
      >
        {history.length === 0 ? (
          <p
            className="text-xs text-text-secondary text-center py-6"
            data-testid="alert-history-empty"
          >
            {t('monitor.noAlertHistory', 'No alert history yet')}
          </p>
        ) : (
          <>
            {Array.from(dateGroups.entries()).map(([dateKey, alerts]) => (
              <div
                key={dateKey}
                className="flex flex-col gap-1.5"
                data-testid={`date-group-${dateKey}`}
              >
                {/* Date group header */}
                <div className="flex items-center gap-2 mt-1 mb-0.5">
                  <span className="text-[10px] font-semibold text-text-secondary uppercase tracking-wider">
                    {dateKey}
                  </span>
                  <div className="flex-1 h-px bg-(--sf-border)" />
                </div>

                {/* Alert entries for this date */}
                {alerts.map((alert) => (
                  <div
                    key={alert.id}
                    className="flex items-start gap-2 p-2 rounded-sm bg-(--sf-bg-card) border border-(--sf-border)"
                    data-testid={`history-entry-${alert.id}`}
                  >
                    {/* Left: Status icon */}
                    <div className="mt-0.5 shrink-0">
                      {alert.endUnknown ? (
                        <Clock className="h-3.5 w-3.5 text-text-secondary" />
                      ) : (
                        <StatusIcon status={alert.status} />
                      )}
                    </div>

                    {/* Center: Alert details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          data-testid={`status-badge-${alert.id}`}
                          title={
                            alert.endUnknown
                              ? t(
                                  'monitor.alertEndUnknown',
                                  'It was dismissed or resolved while its history was not kept up: which of the two is not known.',
                                )
                              : undefined
                          }
                        >
                          <Badge variant={statusBadgeVariant(alert.status)}>
                            {alert.endUnknown
                              ? t('monitor.alertNoLongerOpen', 'No longer open')
                              : t(ALERT_STATUS_KEYS[alert.status])}
                          </Badge>
                        </span>
                        <span data-testid={`severity-badge-${alert.id}`}>
                          <Badge variant={severityBadgeVariant(alert.severity)}>
                            {t(ALERT_SEVERITY_KEYS[alert.severity])}
                          </Badge>
                        </span>
                      </div>
                      <p className="text-xs text-text-primary mt-1 leading-snug">
                        {alertWords(t, alert)}
                      </p>
                      <p className="text-[10px] text-text-secondary mt-0.5 font-mono">
                        {t('monitor.alertReading', {
                          value: formatPercent(alert.currentValue),
                          threshold: formatPercent(alert.threshold),
                        })}
                      </p>
                    </div>

                    {/* Right: Timestamps */}
                    <div className="shrink-0 text-right flex flex-col gap-0.5">
                      <span
                        className="text-[10px] text-text-secondary"
                        data-testid={`triggered-time-${alert.id}`}
                      >
                        {formatStoredDate(alert.triggeredAt, timeFmt().format) ?? unknownDate}
                      </span>
                      {alert.acknowledgedAt && (
                        <span
                          className="text-[10px] text-status-warning"
                          data-testid={`acknowledged-time-${alert.id}`}
                        >
                          {withColon(t('monitor.ack', 'Ack'))}{' '}
                          {formatStoredDate(alert.acknowledgedAt, timeFmt().format) ?? unknownDate}
                        </span>
                      )}
                      {alert.resolvedAt && (
                        <span
                          className="text-[10px] text-status-success"
                          data-testid={`resolved-time-${alert.id}`}
                        >
                          {withColon(t('monitor.resolved', 'Resolved'))}{' '}
                          {formatStoredDate(alert.resolvedAt, timeFmt().format) ?? unknownDate}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ))}

            {/* Show more button */}
            {hasMore && (
              <Button
                variant="ghost"
                size="sm"
                className="self-center mt-1"
                onClick={() => setDisplayLimit((prev) => prev + INITIAL_DISPLAY_LIMIT)}
                data-testid="show-more-btn"
              >
                <ChevronDown className="w-3 h-3 mr-1" />
                {t('monitor.showMore', 'Show more')} (
                {t('monitor.remainingCount', { count: sortedHistory.length - displayLimit })})
              </Button>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
};
