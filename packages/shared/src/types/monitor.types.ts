import type { UUID, ISODateString } from './common.types.js';

/** Alert severity level */
export type AlertSeverity = 'info' | 'warning' | 'critical';

/** Alert status */
export type AlertStatus = 'active' | 'acknowledged' | 'resolved' | 'dismissed';

/** Monitoring metric type */
export type MetricType = 'gauge' | 'counter' | 'rate' | 'percentage';

/** Salesforce API limit information */
export interface ApiLimit {
  name: string;
  max: number;
  remaining: number;
  usedPercent: number;
}

/** API limits snapshot */
export interface LimitsSnapshot {
  orgId: string;
  limits: ApiLimit[];
  timestamp: ISODateString;
}

/** Alert definition */
export interface AlertDefinition {
  id: UUID;
  name: string;
  description: string;
  enabled: boolean;
  metric: string;
  condition: AlertCondition;
  severity: AlertSeverity;
  cooldownMinutes: number;
  notificationChannels: NotificationChannel[];
}

/** Alert condition — when to trigger */
export interface AlertCondition {
  operator: 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';
  threshold: number;
  sustainedSeconds?: number;
}

/** Notification channel type */
export type NotificationChannel =
  | 'toast'
  | 'vscode_notification'
  | 'status_bar'
  | 'sound'
  | 'webhook';

/** Triggered alert instance */
export interface AlertInstance {
  id: UUID;
  definitionId: UUID;
  severity: AlertSeverity;
  status: AlertStatus;
  message: string;
  currentValue: number;
  threshold: number;
  orgId: string;
  triggeredAt: ISODateString;
  acknowledgedAt?: ISODateString;
  resolvedAt?: ISODateString;
  /**
   * Set on an entry of the history closed without anyone seeing how it ended:
   * its `dismissed` says it is no longer open, not that someone dismissed it.
   */
  endUnknown?: true;
  /**
   * UI badge variant. `'anomaly'` is set by
   * AnomalyEngine bridge so AlertsPanel can render the synthetic instance
   * with a distinct visual treatment without inspecting `definitionId`.
   * Absent on alerts produced by the rule-based `AlertEngine.evaluate`
   * pipeline.
   */
  badge?: 'anomaly';
  /**
   * Opaque per-source metadata bag. AnomalyEngine
   * stores `{ mean, stdDev, zScore, recentContext }` here so downstream
   * consumers (the AI narrator, AlertsPanel detail view) can render
   * richer context without widening the core AlertInstance shape.
   */
  metadata?: Record<string, unknown>;
}

/** Monitoring dashboard layout */
export interface DashboardLayout {
  id: UUID;
  name: string;
  widgets: DashboardWidget[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/** Dashboard widget configuration */
export interface DashboardWidget {
  id: UUID;
  type: WidgetType;
  title: string;
  metric: string;
  position: WidgetPosition;
  config: WidgetConfig;
}

/** Dashboard widget types */
export type WidgetType =
  | 'gauge'
  | 'line_chart'
  | 'bar_chart'
  | 'stat_card'
  | 'table'
  | 'alert_list'
  | 'heatmap';

/** Widget position in the grid layout */
export interface WidgetPosition {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Widget-specific configuration */
export interface WidgetConfig {
  refreshInterval?: number;
  timeRange?: string;
  orgIds?: string[];
  soqlQuery?: string;
  thresholds?: { warning: number; critical: number };
}

/** Org health status */
export interface OrgHealthStatus {
  orgId: string;
  /** `unknown` when no signal could be read. */
  overall: 'healthy' | 'degraded' | 'critical' | 'unknown';
  /**
   * The average, out of 100, of the scores of the signals that were read, the
   * one `overall` is drawn from; null when none was. It is the Monitor's only
   * health score: the KPI tile, Home's health card and `sandforge monitor`
   * show it.
   */
  score: number | null;
  apiLimitsStatus: 'ok' | 'warning' | 'critical' | 'unknown';
  storageStatus: 'ok' | 'warning' | 'critical' | 'unknown';
  /** Failed AsyncApexJob rows among those this refresh read; null when they could not be read. */
  failedJobs: number | null;
  /**
   * How many of the most recent AsyncApexJob rows `failedJobs` was counted
   * among: the refresh reads the newest ones only, up to its bound. Null when
   * they could not be read; absent from builds that did not say.
   */
  failedJobsOutOf?: number | null;
  /** Error ApexLog rows of the last 24 hours this refresh read; null when they could not be read. */
  recentErrorLogs: number | null;
  lastChecked: ISODateString;
}

/** Trend data for a single metric */
export interface TrendData {
  limitName: string;
  direction: 'up' | 'down' | 'stable';
  changePercent: number;
  predictedTimeToLimit?: number;
  sparklineData: number[];
  /** ISO timestamps corresponding to each sparklineData entry. When present, charts should use these instead of synthesizing timestamps. */
  timestamps?: string[];
}

/** Custom metric definition */
export interface CustomMetric {
  id: UUID;
  name: string;
  description: string;
  soqlQuery: string;
  type: MetricType;
  unit?: string;
  refreshInterval: number;
  orgId: string;
}

/** Job insight type produced by JobAnalyzer */
export type JobInsightType = 'frequent_failures' | 'long_running' | 'high_consumer' | 'stuck';

/** What an insight found, which a page says in its own language. */
export type JobInsightFacts =
  | {
      type: 'stuck';
      jobType: string;
      jobId: string;
      status: string;
      done: number;
      total: number;
      /** How long its batches were watched without moving. */
      stillMinutes: number;
      /** From how long on a batch is called stuck. */
      boundMinutes: number;
    }
  | {
      type: 'frequent_failures';
      jobType: string;
      failed: number;
      /** How many jobs were read. */
      jobs: number;
      /** The batch executions in error those failures report. */
      errors: number;
      /** From how many failures on they are a pattern. */
      threshold: number;
    }
  | {
      type: 'long_running';
      count: number;
      /** From how long after its submission on a job is told. */
      boundMinutes: number;
      /** The one submitted first. */
      oldest: {
        jobType: string;
        jobId: string;
        status: string;
        ageMinutes: number;
        /** Its batches, and how long they were watched without moving; absent of a job that counts none. */
        batches?: { done: number; total: number; stillMinutes?: number };
      };
    };

/** Insight about Apex job patterns */
export interface JobInsight {
  type: JobInsightType;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
  affectedJobs: string[];
  recommendation: string;
  /** What `title` and `detail` say in English. */
  facts?: JobInsightFacts;
}

/** Async Apex job record from Salesforce */
export interface AsyncApexJob {
  id: string;
  apexClassId: string;
  apexClassName: string;
  status: 'Queued' | 'Processing' | 'Completed' | 'Failed' | 'Aborted' | 'Preparing' | 'Holding';
  jobType: 'BatchApex' | 'Future' | 'Queueable' | 'ScheduledApex' | 'SharingRecalculation';
  numberOfErrors: number;
  totalJobItems: number;
  jobItemsProcessed: number;
  extendedStatus?: string;
  createdDate: ISODateString;
  completedDate?: ISODateString;
  createdById: string;
  createdByName: string;
}

/** Org info fetched for overview panel */
export interface OrgInfo {
  name: string;
  orgId: string;
  type: 'Production' | 'Sandbox' | 'Scratch' | 'Developer';
  edition: string;
  instanceName: string;
  /**
   * The newest API version the org serves, as `/services/data` lists it: the
   * org's release, not the version SandForge's connection happens to speak.
   */
  apiVersion: string;
  userCount: number;
  customObjectCount: number;
  apexClassCount: number;
  flowCount: number;
  /** Salesforce release name, e.g. "Spring '26" */
  releaseName?: string;
  /** Next major release name, e.g. "Summer '26" */
  nextReleaseName?: string;
  /** Approximate next release date, e.g. "2026-06-14" */
  nextReleaseDate?: string;
  /** Whether the org runs on Hyperforce */
  isHyperforce?: boolean;
  /** Datacenter / pod location, e.g. "US East (AWS)" */
  datacenter?: string;
  /** Namespace prefix if managed package org */
  namespacePrefix?: string;
  /** Org creation date */
  createdDate?: ISODateString;
  /** Number of active licenses */
  activeLicenses?: number;
  /** Salesforce stack/pod, e.g. "na45-pod1" */
  podName?: string;
}
