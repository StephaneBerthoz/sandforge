import type {
  AlertSeverity,
  AlertStatus,
  AnomalyCode,
  AnomalySeverity,
  AnomalyType,
} from '@sandforge/shared';
import type { BadgeVariant } from '../../components/ui/Badge';
import { withUnit } from '../../utils/formatters';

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

/** Megabytes as gigabytes with one decimal, their unit beside them. */
export function fmtGB(mb: number): string {
  return withUnit(mb / 1024, 'GB', { least: 1 });
}
