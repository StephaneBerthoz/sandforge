import type {
  AlertSeverity,
  AlertStatus,
  AnomalyCode,
  AnomalySeverity,
  AnomalyType,
} from '@sandforge/shared';
import type { TFunction } from 'i18next';
import type { BadgeVariant } from '../../components/ui/Badge';

/** Job info for display in the jobs DataTable. */
export interface JobDisplayInfo {
  id: string;
  jobType: string;
  status: string;
  objectType?: string;
  createdBy: string;
  createdDate: string;
  totalRecords?: number;
  processedRecords?: number;
  failedRecords?: number;
}

/** The name of each status an alert goes through. */
export const ALERT_STATUS_KEYS: Record<AlertStatus, string> = {
  active: 'monitor.alertStatus.active',
  acknowledged: 'monitor.alertStatus.acknowledged',
  resolved: 'monitor.alertStatus.resolved',
  dismissed: 'monitor.alertStatus.dismissed',
};

/** The name of each severity of an alert. */
export const ALERT_SEVERITY_KEYS: Record<AlertSeverity, string> = {
  critical: 'monitor.alertSeverity.critical',
  warning: 'monitor.alertSeverity.warning',
  info: 'monitor.alertSeverity.info',
};

/** The name of each severity of an anomaly. */
export const ANOMALY_SEVERITY_KEYS: Record<AnomalySeverity, string> = {
  high: 'monitor.anomalySeverity.high',
  medium: 'monitor.anomalySeverity.medium',
  low: 'monitor.anomalySeverity.low',
};

/** What a scan found, by the kind of anomaly. */
export const ANOMALY_TYPE_KEYS: Record<AnomalyType, string> = {
  outlier: 'monitor.anomalyType.outlier',
  pattern: 'monitor.anomalyType.pattern',
  inconsistency: 'monitor.anomalyType.inconsistency',
  empty: 'monitor.anomalyType.empty',
  duplicate: 'monitor.anomalyType.duplicate',
};

/** What a scan says of an anomaly, by its code. */
export const ANOMALY_CODE_KEYS: Record<AnomalyCode, string> = {
  OUTLIERS: 'monitor.anomalyFound.outliers',
  DATE_BURSTS: 'monitor.anomalyFound.dateBursts',
  FUTURE_DATES: 'monitor.anomalyFound.futureDates',
  NEGATIVE_VALUES: 'monitor.anomalyFound.negativeValues',
  MOSTLY_EMPTY: 'monitor.anomalyFound.mostlyEmpty',
  DUPLICATES: 'monitor.anomalyFound.duplicates',
};

/** Returns progress bar variant based on usage. */
export function usageVariant(pct: number): 'default' | 'warning' | 'error' {
  if (pct > 80) return 'error';
  if (pct >= 60) return 'warning';
  return 'default';
}

/** Returns badge variant based on usage. */
export function usageBadge(pct: number): BadgeVariant {
  if (pct > 80) return 'error';
  if (pct >= 60) return 'warning';
  return 'success';
}

/** The word of each status an org gives its jobs, its deployments and its sandbox copies. */
const ORG_STATUS_KEYS: ReadonlyMap<string, string> = new Map([
  ['Queued', 'monitor.orgStatus.queued'],
  ['Holding', 'monitor.orgStatus.holding'],
  ['Preparing', 'monitor.orgStatus.preparing'],
  ['Processing', 'monitor.orgStatus.processing'],
  ['Completed', 'monitor.orgStatus.completed'],
  ['Failed', 'monitor.orgStatus.failed'],
  ['Aborted', 'monitor.orgStatus.aborted'],
  ['Pending', 'monitor.orgStatus.pending'],
  ['InProgress', 'monitor.orgStatus.inProgress'],
  ['Succeeded', 'monitor.orgStatus.succeeded'],
  ['Canceled', 'monitor.orgStatus.canceled'],
  ['Canceling', 'monitor.orgStatus.canceling'],
  ['FinalizingDeploy', 'monitor.orgStatus.finalizing'],
  ['Sampling', 'monitor.orgStatus.sampling'],
  ['Suspended', 'monitor.orgStatus.suspended'],
  ['Stopped', 'monitor.orgStatus.stopped'],
  ['Pending Activation', 'monitor.orgStatus.pendingActivation'],
  ['Activating', 'monitor.orgStatus.activating'],
  ['Discarding', 'monitor.orgStatus.discarding'],
  ['Deleting', 'monitor.orgStatus.deleting'],
  ['Locking', 'monitor.orgStatus.locking'],
  ['Locked', 'monitor.orgStatus.locked'],
  ['Unknown', 'monitor.orgStatus.unknown'],
]);

/**
 * A status of the org in the interface language: a French page read
 * "Completed" beside "Terminé". One the org has since been given is shown as
 * the org writes it.
 */
export function orgStatusWord(t: TFunction, status: string): string {
  const key = ORG_STATUS_KEYS.get(status);
  return key === undefined ? status : t(key);
}
