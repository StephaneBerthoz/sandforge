import React, { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { AlertInstance, AlertSeverity } from '@sandforge/shared';
import { cn } from '../../theme';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import type { BadgeVariant } from '../../components/ui/Badge';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { dateTimeFormat, formatPercent, formatStoredDate } from '../../utils/formatters';
import { alertWords } from '../../utils/limitAlerts';
import { ALERT_SEVERITY_KEYS } from './monitorUtils';

/** Payload returned by monitor:alerts:result. */
interface AlertsPayload {
  alerts: AlertInstance[];
}

/** AlertsPanel component props. */
export interface AlertsPanelProps {
  /** Pre-fetched alerts to display. When provided, skips the bridge query. */
  alerts?: AlertInstance[];
  /** External acknowledge handler (overrides bridge mutation). */
  onAcknowledge?: (id: string) => void;
  /** External dismiss handler (overrides bridge mutation). */
  onDismiss?: (id: string) => void;
  /**
   * Called after an acknowledge or dismiss succeeds, so the owner of the
   * pre-fetched `alerts` can ask for them again. Without it the panel refetches
   * its own query.
   */
  onAlertsChanged?: () => void;
  className?: string;
}

const severityVariant: Record<AlertSeverity, BadgeVariant> = {
  info: 'info',
  warning: 'warning',
  critical: 'error',
};

const severityIcon: Record<AlertSeverity, string> = {
  info: '\u2139',
  warning: '\u26A0',
  critical: '\u2716',
};

/** Panel displaying active alerts with severity indicators. */
export const AlertsPanel: React.FC<AlertsPanelProps> = React.memo(
  ({
    alerts: alertsProp,
    onAcknowledge: onAcknowledgeProp,
    onDismiss: onDismissProp,
    onAlertsChanged,
    className,
  }) => {
    const { t } = useTranslation();

    /** Bridge query for alerts — skipped when alerts are provided via props. */
    const alertsQuery = useBridgeQuery<AlertsPayload>('monitor:alerts', undefined, {
      responseType: 'monitor:alerts:result',
      skip: alertsProp !== undefined,
    });

    /** Bridge mutation for acknowledging an alert. */
    const acknowledgeMutation = useBridgeMutation<{ success: boolean }>(
      'monitor:alert:acknowledge',
      {
        responseType: 'monitor:alert:acknowledge:response',
      },
    );

    /** Bridge mutation for dismissing an alert. */
    const dismissMutation = useBridgeMutation<{ success: boolean }>('monitor:alert:dismiss', {
      responseType: 'monitor:alert:dismiss:response',
    });

    /**
     * Refetch alerts after a successful acknowledge or dismiss: through the
     * owner of the pre-fetched alerts when there is one, since this panel's own
     * query is skipped then and its answer would reach nobody else. Depends on
     * the refetch function, which is stable, not on the query object, which is
     * new on every render and re-ran the effect after each answer.
     */
    const refetchAlerts = onAlertsChanged ?? alertsQuery.refetch;
    useEffect(() => {
      if (acknowledgeMutation.data || dismissMutation.data) {
        refetchAlerts();
      }
    }, [acknowledgeMutation.data, dismissMutation.data, refetchAlerts]);

    /** The answer to Acknowledge or Dismiss that did not come, or refused: the alert stays as it was. */
    const failed = acknowledgeMutation.error ? acknowledgeMutation : dismissMutation;

    /** Resolve alerts from props or bridge query. */
    const alerts = alertsProp ?? alertsQuery.data?.alerts ?? [];

    /** Handle acknowledge — use prop callback or bridge mutation. */
    const handleAcknowledge = useCallback(
      (id: string) => {
        if (onAcknowledgeProp) {
          onAcknowledgeProp(id);
        } else {
          acknowledgeMutation.mutate({ alertId: id });
        }
      },
      [onAcknowledgeProp, acknowledgeMutation],
    );

    /** Handle dismiss — use prop callback or bridge mutation. */
    const handleDismiss = useCallback(
      (id: string) => {
        if (onDismissProp) {
          onDismissProp(id);
        } else {
          dismissMutation.mutate({ alertId: id });
        }
      },
      [onDismissProp, dismissMutation],
    );

    const activeAlerts = alerts.filter((a) => a.status === 'active' || a.status === 'acknowledged');

    return (
      <Card className={cn('border-0 bg-transparent shadow-none', className)}>
        <CardHeader
          title={t('monitor.alerts')}
          subtitle={t('monitor.activeAlertCount', {
            count: activeAlerts.length,
            defaultValue: '{{count}} active',
          })}
        />
        <CardBody className="flex flex-col gap-2 max-h-60 overflow-y-auto">
          {failed.error && (
            <ErrorBanner
              message={failed.error}
              code={failed.errorCode}
              data-testid="alerts-action-error"
            />
          )}
          {activeAlerts.length === 0 ? (
            <p className="text-xs text-text-secondary text-center py-4">{t('monitor.noAlerts')}</p>
          ) : (
            activeAlerts.map((alert) => (
              <div
                key={alert.id}
                className={cn(
                  'flex items-start gap-2 p-2 rounded-sm border-l-3',
                  'bg-(--sf-bg-card)',
                  'border border-(--sf-border)',
                  alert.severity === 'critical' && 'border-l-(--sf-error)',
                  alert.severity === 'warning' && 'border-l-(--sf-warning)',
                  alert.severity === 'info' && 'border-l-(--sf-info)',
                )}
                data-testid={`alert-${alert.id}`}
              >
                <span className="text-sm shrink-0">{severityIcon[alert.severity]}</span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge variant={severityVariant[alert.severity]}>
                      {t(ALERT_SEVERITY_KEYS[alert.severity])}
                    </Badge>
                    <span className="text-xs text-text-secondary">
                      {formatStoredDate(
                        alert.triggeredAt,
                        dateTimeFormat({ hour: '2-digit', minute: '2-digit', second: '2-digit' })
                          .format,
                      ) ?? t('common.dateUnknown')}
                    </span>
                  </div>
                  <p className="text-xs text-text-primary mt-1">{alertWords(t, alert)}</p>
                  <p className="text-[10px] text-text-secondary mt-0.5 font-mono">
                    {t('monitor.alertReading', {
                      value: formatPercent(alert.currentValue),
                      threshold: formatPercent(alert.threshold),
                    })}
                  </p>
                  <div className="flex gap-2 mt-1.5">
                    {alert.status === 'active' && (
                      <Button variant="ghost" size="sm" onClick={() => handleAcknowledge(alert.id)}>
                        {t('monitor.acknowledge')}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => handleDismiss(alert.id)}>
                      {t('monitor.dismiss')}
                    </Button>
                  </div>
                </div>
              </div>
            ))
          )}
        </CardBody>
      </Card>
    );
  },
);

AlertsPanel.displayName = 'AlertsPanel';
