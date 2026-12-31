import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Rocket } from 'lucide-react';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useOrgStore } from '../../stores/useOrgStore';
import { Skeleton } from '../../components/ui/Skeleton';
import { Badge } from '../../components/ui/Badge';
import { Timeline } from '../../components/ui/Timeline';
import type { TimelineItem, TimelineStatus } from '../../components/ui/Timeline';
import type { DeploymentEntry } from '@sandforge/shared';
import { ListCapNote } from './ListCapNote';
import { orgStatusWord } from './monitorUtils';
import { dateTimeFormat, formatStoredDate, formatNumber } from '../../utils/formatters';

/** Response shape from monitor:deployments. */
interface DeploymentData {
  success: boolean;
  deployments: DeploymentEntry[];
  /** The read stopped at its bound: older deployments are not listed. */
  truncated?: boolean;
  error?: string;
}

/** Maps deployment status to timeline status. */
function statusToTimelineStatus(status: DeploymentEntry['status']): TimelineStatus {
  switch (status) {
    case 'Succeeded':
      return 'success';
    case 'Failed':
      return 'error';
    case 'Canceled':
      return 'warning';
    case 'InProgress':
      return 'info';
    case 'Pending':
      return 'info';
    default:
      return 'info';
  }
}

/** Formats an ISO date to a readable local string; null when the org sent no date. */
function formatDate(iso: string): string | null {
  return formatStoredDate(
    iso,
    dateTimeFormat({
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format,
  );
}

/**
 * Panel displaying recent deployments in a timeline format.
 *
 * Fetches data via useBridgeQuery('monitor:deployments') and renders
 * deployment entries using the Timeline component with status badges.
 */
export const DeploymentTimeline: React.FC = () => {
  const { t } = useTranslation();
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);

  const { data, loading } = useBridgeQuery<DeploymentData>(
    'monitor:deployments',
    selectedOrgId ? { orgId: selectedOrgId } : undefined,
    { responseType: 'monitor:deployments:response', skip: !selectedOrgId },
  );

  const deployments = useMemo(() => data?.deployments ?? [], [data?.deployments]);

  const timelineItems: TimelineItem[] = useMemo(
    () =>
      deployments.map((d) => ({
        title: `${d.createdBy} - ${t('monitor.deployments.componentCount', { count: d.componentCount })}`,
        description:
          d.errorCount > 0
            ? `${orgStatusWord(t, d.status)} (${t('monitor.deployments.errorCount', { count: d.errorCount })})`
            : orgStatusWord(t, d.status),
        // One that is not a date threw "Invalid time value": no deployment showed.
        timestamp: formatDate(d.startDate) ?? t('common.dateUnknown'),
        status: statusToTimelineStatus(d.status),
      })),
    [deployments, t],
  );

  if (loading) {
    return (
      <div
        className="rounded-lg border border-subtle bg-surface-1 p-4"
        data-testid="deployment-timeline-loading"
      >
        <Skeleton variant="rect" height="200px" />
      </div>
    );
  }

  return (
    <div
      className="rounded-lg border border-subtle bg-surface-1 p-4"
      data-testid="deployment-timeline"
    >
      <div className="flex items-center gap-2 mb-3">
        <Rocket className="w-4 h-4 text-text-secondary" />
        <h3 className="text-sm font-semibold text-text-primary">
          {t('monitor.deployments.title', 'Recent Deployments')}
        </h3>
        {deployments.length > 0 && (
          <Badge variant="default">{formatNumber(deployments.length)}</Badge>
        )}
      </div>

      {data?.truncated && <ListCapNote shown={deployments.length} testId="deployment-list-cap" />}

      {deployments.length === 0 ? (
        <p
          className="text-xs text-text-secondary text-center py-6"
          data-testid="deployment-timeline-empty"
        >
          {t('monitor.deployments.empty', 'No recent deployments')}
        </p>
      ) : (
        <div className="max-h-64 overflow-y-auto" data-testid="deployment-timeline-list">
          <Timeline items={timelineItems} />
        </div>
      )}
    </div>
  );
};
