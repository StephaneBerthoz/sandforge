import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import type {
  AlertInstance,
  ApiLimit,
  TrendData,
  JobInsight,
  OrgInfo,
  MonitorOpenApexJobsResponse,
  MonitorAlertsResultMessage,
} from '@sandforge/shared';
import type { TrendSeries } from './TrendCharts';
import type { JobDisplayInfo } from './MonitorPage';
import type { OrgHealthStatus } from './HealthCheckPanel';
import { formatRelativeTime, formatStoredDate } from '../../utils/formatters';
import { useRefusalText } from '../../hooks/useRefusalText';

/** Payload received from monitor:data message. */
interface MonitorData {
  limits: ApiLimit[];
  jobs: JobDisplayInfo[];
  /** The recent-job window came back full: the org may hold older jobs. */
  jobsTruncated?: boolean;
  /** The Org Health Check's score, null when none of its signals could be read. */
  healthScore: number | null;
  trends?: Record<string, TrendData>;
  jobInsights?: JobInsight[];
  orgInfo?: OrgInfo;
  orgHealthStatus?: OrgHealthStatus;
  lastUpdated: string;
}

/** What the host answers to `monitor:open-apex-jobs`. */
type OpenApexJobsOutcome = MonitorOpenApexJobsResponse['payload'];

/** Auto-refresh interval in milliseconds. */
const AUTO_REFRESH_INTERVAL_MS = 30_000;

/** Stale data threshold in milliseconds (2 minutes). */
const STALE_THRESHOLD_MS = 120_000;

/** Number of consecutive failures before declaring connection lost. */
const CONNECTION_LOST_THRESHOLD = 3;

/** Finds a limit by name or returns a default. */
function findLimit(limits: ApiLimit[], name: string): ApiLimit {
  return limits.find((l) => l.name === name) ?? { name, max: 0, remaining: 0, usedPercent: 0 };
}

/** The catalogue key of each trended limit's name (`MONITOR_KEY_LIMITS`). */
const TREND_NAME_KEYS: Readonly<Record<string, string>> = {
  DailyApiRequests: 'monitor.trendNames.dailyApiRequests',
  DataStorageMB: 'monitor.trendNames.dataStorage',
  FileStorageMB: 'monitor.trendNames.fileStorage',
  DailyBulkApiBatches: 'monitor.trendNames.dailyBulkApiBatches',
  DailyBulkV2QueryJobs: 'monitor.trendNames.dailyBulkV2QueryJobs',
  DailyAsyncApexExecutions: 'monitor.trendNames.dailyAsyncApexExecutions',
};

/**
 * How long ago the data was read, in the interface language and in one unit
 * picked by its size: seconds, minutes, hours, then days. The header wrote
 * "5555h ago" in English whatever the language, and the stale badge beside it
 * "333315m", the same age in another unit. A time ahead of this machine's
 * clock is read as now, never as one to come.
 */
function readAgo(iso: string): string {
  return (
    formatStoredDate(iso, (date) =>
      formatRelativeTime(new Date(Math.min(date.getTime(), Date.now()))),
    ) ?? ''
  );
}

/** Prediction item returned by the hook. */
export interface PredictionItem {
  limitName: string;
  currentUsage: number;
  estimatedHoursToLimit: number;
}

/** Return type for the useMonitorPageData hook. */
export interface MonitorPageData {
  /** Whether the monitor query is loading. */
  loading: boolean;
  /** Error message from the monitor query. */
  error: string | null;
  /** Raw limits array from the monitor data. */
  limits: ApiLimit[];
  /** Jobs from the monitor data. */
  jobs: JobDisplayInfo[];
  /** Whether the job list stops at its window, with older jobs left unread. */
  jobsTruncated: boolean;
  /** Raw trends record keyed by limit name. */
  trends: Record<string, TrendData>;
  /**
   * The extension's job insights verdict. `[]` means "scanned, nothing found";
   * `null` means no verdict was received: no payload yet, or a payload without
   * the field. The two must never be merged.
   */
  jobInsights: JobInsight[] | null;
  /** Org metadata (edition, instance, users, etc.). */
  orgInfo: OrgInfo | undefined;
  /** ISO timestamp of last data refresh. */
  lastUpdated: string | null;
  /** How long ago the data was read, in the interface language ("3 days ago"). */
  lastUpdatedStr: string;
  /** Number of active or acknowledged alerts. */
  activeAlertsCount: number;
  /** Active alerts, from the page's one `monitor:alerts` query. */
  alerts: AlertInstance[];
  /** Alert history, from that same query. */
  alertHistory: AlertInstance[];
  /** Asks for the alerts again, after an acknowledge or dismiss changed them. */
  refetchAlerts: () => void;
  /** DailyApiRequests limit detail. */
  apiLimit: ApiLimit;
  /** DataStorageMB limit detail. */
  storageLimit: ApiLimit;
  /** FileStorageMB limit detail. */
  fileStorageLimit: ApiLimit;
  /** Limits sorted by usage percentage descending. */
  sortedLimits: ApiLimit[];
  /** Limits at or above 60% usage. */
  criticalLimits: ApiLimit[];
  /** Trend chart data points for the DailyApiRequests sparkline. */
  trendChartData: Array<{ timestamp: number; value: number }>;
  /** Multi-series trend data for the TrendCharts component. */
  trendSeries: TrendSeries[];
  /** Predictions for limits approaching exhaustion. */
  predictions: PredictionItem[];
  /** Whether a background refresh is in progress (distinct from initial load). */
  isRefreshing: boolean;
  /** Whether lastUpdated exceeds the stale threshold (2 minutes). */
  isStale: boolean;
  /** Number of consecutive auto-refresh failures. */
  consecutiveFailures: number;
  /** True when consecutiveFailures >= 3 (connection considered lost). */
  connectionLost: boolean;
  /** Per-section error state for partial refresh failures. */
  sectionErrors: Record<string, string>;
  /** Whether error details panel is expanded. */
  showErrorDetails: boolean;
  /** Toggle error details visibility. */
  toggleErrorDetails: () => void;
  /** Retry only the failed sections. */
  retryFailed: () => void;
  /** Whether auto-refresh is enabled. */
  autoRefresh: boolean;
  /** Toggle auto-refresh on/off. */
  setAutoRefresh: (value: boolean) => void;
  /** Manually trigger a data refresh. */
  handleRefresh: () => void;
  /**
   * Asks the extension to open the selected org's Setup > Apex Jobs page.
   * Sends the org id only: the address is built extension-side, from org state.
   */
  openApexJobs: () => void;
  /** Whether an open request is still waiting for the host's answer. */
  openingApexJobs: boolean;
  /**
   * Why the last open failed (the browser did not open the page, or the
   * extension refused the request), or `null`.
   */
  openApexJobsError: string | null;
  /** Org health status from the monitor:data response. */
  orgHealthStatus: OrgHealthStatus | undefined;
}

/**
 * Extracts all data-fetching logic, bridge queries, derived state,
 * and side-effects from MonitorPage into a single composable hook.
 *
 * This hook manages:
 * - Bridge queries for monitor data and alerts
 * - Bridge mutation that opens Setup > Apex Jobs for the selected org
 * - All useMemo derived state (limits, jobs, trends, predictions, etc.)
 * - The ticker that moves the data's age on
 * - The auto-refresh interval effect
 * - The error notification effect
 */
export function useMonitorPageData(): MonitorPageData {
  const { t } = useTranslation();
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const addNotification = useNotificationStore((s) => s.addNotification);

  const [autoRefresh, setAutoRefresh] = useState(false);
  const [, setAgeTick] = useState(0);
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);
  const [sectionErrors, setSectionErrors] = useState<Record<string, string>>({});
  const [showErrorDetails, setShowErrorDetails] = useState(false);
  const autoRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const prevErrorRef = useRef<string | null>(null);
  const prevLoadingRef = useRef(false);

  // Bridge queries
  const monitorQuery = useBridgeQuery<MonitorData>(
    'monitor:refresh',
    selectedOrgId ? { orgId: selectedOrgId } : undefined,
    // Another org's figures never stand under this one's name.
    { responseType: 'monitor:data', skip: !selectedOrgId, dropOnChange: true },
  );

  const openApexJobsMutation = useBridgeMutation<OpenApexJobsOutcome>('monitor:open-apex-jobs', {
    // VS Code may ask before opening an external site, and the host only
    // answers once the user has decided. The 30 s default would report a
    // page that did open as a failure, and drop the answer that says so.
    timeoutMs: 300_000,
  });

  // One query feeds the alerts KPI, the alerts panel and the history panel.
  // Each used to send its own: three identical requests per mount, and since a
  // reply answers only the request that carries its correlation id, an
  // acknowledge refreshed the alerts panel and left the history on the old status.
  const alertsQuery = useBridgeQuery<MonitorAlertsResultMessage['payload']>(
    'monitor:alerts',
    undefined,
    { responseType: 'monitor:alerts:result', skip: !selectedOrgId },
  );

  // Derived state
  const loading = monitorQuery.loading;
  const error = monitorQuery.error;
  const data = monitorQuery.data;
  const limits = useMemo(() => data?.limits ?? [], [data?.limits]);
  // Memoised fallbacks keep referential stability when there is no data yet,
  // so the memoised page sections don't re-render on every parent render.
  const jobs = useMemo(() => data?.jobs ?? [], [data?.jobs]);
  const jobsTruncated = data?.jobsTruncated === true;
  const trends = useMemo(() => data?.trends ?? {}, [data?.trends]);
  // `?? null`, not `?? []`: an absent field is no verdict, and `[]` would be
  // read downstream as "scanned, nothing found".
  const jobInsights = data?.jobInsights ?? null;
  const orgInfo = data?.orgInfo;
  const orgHealthStatus = data?.orgHealthStatus;
  const lastUpdated = data?.lastUpdated ?? null;

  // The org on screen only. The extension keeps one list for every org of
  // the window and an alert's message does not name its org, so another
  // org's storage alert read as this org's.
  const alerts = useMemo(
    () => (alertsQuery.data?.alerts ?? []).filter((a) => a.orgId === selectedOrgId),
    [alertsQuery.data?.alerts, selectedOrgId],
  );
  const alertHistory = useMemo(
    () => (alertsQuery.data?.history ?? []).filter((a) => a.orgId === selectedOrgId),
    [alertsQuery.data?.history, selectedOrgId],
  );
  const refetchAlerts = alertsQuery.refetch;

  const activeAlertsCount = useMemo(
    () => alerts.filter((a) => a.status === 'active' || a.status === 'acknowledged').length,
    [alerts],
  );

  const apiLimit = useMemo(() => findLimit(limits, 'DailyApiRequests'), [limits]);
  const storageLimit = useMemo(() => findLimit(limits, 'DataStorageMB'), [limits]);
  const fileStorageLimit = useMemo(() => findLimit(limits, 'FileStorageMB'), [limits]);

  const sortedLimits = useMemo(
    () => [...limits].sort((a, b) => b.usedPercent - a.usedPercent),
    [limits],
  );

  const criticalLimits = useMemo(
    () => sortedLimits.filter((l) => l.usedPercent >= 60),
    [sortedLimits],
  );

  // Trend chart data
  const trendChartData = useMemo(() => {
    const apiTrend = trends['DailyApiRequests'];
    if (!apiTrend || apiTrend.sparklineData.length < 2) return [];
    return apiTrend.sparklineData.map((value, i) => ({
      timestamp: apiTrend.timestamps?.[i]
        ? new Date(apiTrend.timestamps[i]).getTime()
        : Date.now() - (apiTrend.sparklineData.length - 1 - i) * 15 * 60 * 1000,
      value,
    }));
  }, [trends]);

  const trendSeries: TrendSeries[] = useMemo(() => {
    const colorMap: Record<string, string> = {
      DailyApiRequests: 'var(--sf-info, #3B82F6)',
      DataStorageMB: 'var(--sf-success, #10B981)',
      DailyBulkApiBatches: 'var(--sf-warning, #F59E0B)',
      DailyAsyncApexExecutions: 'var(--sf-accent, #8B5CF6)',
    };
    return Object.entries(trends)
      .filter(([, td]) => td.sparklineData.length >= 2)
      .map(([key, td]) => ({
        id: key,
        // Cut at its capitals, an API name read "Data Storage M B", in every
        // language: the trended limits are named by the catalogue, and one
        // it does not name keeps the name Salesforce gives it.
        name: TREND_NAME_KEYS[key] ? t(TREND_NAME_KEYS[key]) : key,
        color: colorMap[key] ?? 'var(--sf-accent)',
        data: td.sparklineData.map((value, i) => ({
          timestamp:
            td.timestamps?.[i] ??
            new Date(Date.now() - (td.sparklineData.length - 1 - i) * 15 * 60 * 1000).toISOString(),
          value,
        })),
      }));
  }, [trends, t]);

  const predictions = useMemo(() => {
    return Object.entries(trends)
      .filter(([, td]) => td.predictedTimeToLimit !== undefined && td.predictedTimeToLimit > 0)
      .map(([key, td]) => ({
        limitName: key,
        currentUsage: findLimit(limits, key).usedPercent,
        estimatedHoursToLimit: td.predictedTimeToLimit ?? 999,
      }));
  }, [trends, limits]);

  // isRefreshing: true when loading but we already have data (not initial load)
  const isRefreshing = loading && lastUpdated !== null;

  // Written as the page renders, so a language picked meanwhile rewrites it
  // at once; the ticker below renders it again as it ages.
  const lastUpdatedStr = lastUpdated ? readAgo(lastUpdated) : '';

  const isStale =
    lastUpdated !== null && Date.now() - new Date(lastUpdated).getTime() > STALE_THRESHOLD_MS;

  // Connection lost when 3+ consecutive failures
  const connectionLost = consecutiveFailures >= CONNECTION_LOST_THRESHOLD;

  // Track consecutive failures: increment on new error, reset on success
  useEffect(() => {
    const currentError = monitorQuery.error;
    const currentLoading = monitorQuery.loading;
    const prevError = prevErrorRef.current;
    const prevLoading = prevLoadingRef.current;

    // Transition from loading to not-loading
    if (prevLoading && !currentLoading) {
      if (currentError && currentError !== prevError) {
        // New error after a refresh cycle
        setConsecutiveFailures((prev) => prev + 1);
        setSectionErrors((prev) => ({ ...prev, monitor: currentError }));
      } else if (!currentError) {
        // Successful refresh -- reset failures
        setConsecutiveFailures(0);
        setSectionErrors({});
      }
    }

    prevErrorRef.current = currentError;
    prevLoadingRef.current = currentLoading;
  }, [monitorQuery.error, monitorQuery.loading]);

  const toggleErrorDetails = useCallback(() => {
    setShowErrorDetails((prev) => !prev);
  }, []);

  const retryFailed = useCallback(() => {
    monitorQuery.refetch();
  }, [monitorQuery]);

  // Error notification effect
  useEffect(() => {
    if (monitorQuery.error) {
      addNotification({
        level: 'error',
        title: t('monitor.errorTitle', 'Monitor Error'),
        message: monitorQuery.error,
      });
    }
  }, [monitorQuery.error, addNotification, t]);

  // The data's age, and whether it is stale, move on every 10 s.
  useEffect(() => {
    if (!lastUpdated) return;
    const interval = setInterval(() => setAgeTick((tick) => tick + 1), 10_000);
    return () => clearInterval(interval);
  }, [lastUpdated]);

  // Auto-refresh effect. Depends on `monitorQuery.refetch`, which changes only
  // with the request it sends, rather than on the whole `monitorQuery`: that
  // object is rebuilt whenever its data, loading flag or error changes, so
  // each refresh would restart this 30 s interval. It used to be rebuilt on
  // every render, and the time-ago ticker (10 s) reset the interval before
  // auto-refresh ever fired.
  const monitorRefetch = monitorQuery.refetch;
  // A hidden panel keeps running, and so did this interval: an org was read
  // every 30 s from a tab nobody was looking at. It waits for the panel.
  const panelVisible = useAppStore((s) => s.panelVisible);
  useEffect(() => {
    if (autoRefresh && selectedOrgId && panelVisible) {
      autoRefreshRef.current = setInterval(() => monitorRefetch(), AUTO_REFRESH_INTERVAL_MS);
    }
    return () => {
      if (autoRefreshRef.current) {
        clearInterval(autoRefreshRef.current);
        autoRefreshRef.current = null;
      }
    };
  }, [autoRefresh, selectedOrgId, panelVisible, monitorRefetch]);

  // Back in view after a refresh was due, the page reads the org at once
  // rather than a full interval later.
  const wasVisibleRef = useRef(panelVisible);
  useEffect(() => {
    const returned = panelVisible && !wasVisibleRef.current;
    wasVisibleRef.current = panelVisible;
    if (!returned || !autoRefresh || !selectedOrgId) return;
    const age = lastUpdated ? Date.now() - new Date(lastUpdated).getTime() : Infinity;
    if (!(age < AUTO_REFRESH_INTERVAL_MS)) monitorRefetch();
  }, [panelVisible, autoRefresh, selectedOrgId, lastUpdated, monitorRefetch]);

  const handleRefresh = useCallback(() => monitorQuery.refetch(), [monitorQuery]);
  // ── Setup > Apex Jobs: a link, not an abort ──
  //
  // SandForge aborts no job: `AsyncApexJob` is not updateable, so an in-product
  // abort could never succeed. The page this opens is where an abort works, by
  // the user's hand. The request names the org and nothing else (the extension
  // builds the address from its own org state), and it needs no confirmation:
  // nothing in the org changes on click.
  const openApexJobsMutate = openApexJobsMutation.mutate;
  const openApexJobs = useCallback(() => {
    if (selectedOrgId) openApexJobsMutate({ orgId: selectedOrgId });
  }, [selectedOrgId, openApexJobsMutate]);
  // An open error names the org whose page did not open, and says nothing
  // about the next one; nor do the refreshes that failed. The ref fires the
  // reset on a real change only — never at mount, and never because `reset`
  // came back as a new function.
  const openApexJobsReset = openApexJobsMutation.reset;
  const lastOpenApexJobsOrgRef = useRef(selectedOrgId);
  useEffect(() => {
    if (lastOpenApexJobsOrgRef.current === selectedOrgId) return;
    lastOpenApexJobsOrgRef.current = selectedOrgId;
    openApexJobsReset();
    setConsecutiveFailures(0);
    setSectionErrors({});
  }, [selectedOrgId, openApexJobsReset]);
  const openApexJobsOutcome = openApexJobsMutation.data;
  // Two failures, one reading: a refusal answers on `monitor:error` (the
  // mutation's error), a browser that did not open answers `status: 'error'`.
  const openApexJobsError = useRefusalText(
    openApexJobsMutation.error ??
      (openApexJobsOutcome?.status === 'error' ? openApexJobsOutcome.message : null),
  );
  const openingApexJobs = openApexJobsMutation.loading;

  return {
    loading,
    error,
    limits,
    jobs,
    jobsTruncated,
    trends,
    jobInsights,
    orgInfo,
    lastUpdated,
    lastUpdatedStr,
    activeAlertsCount,
    alerts,
    alertHistory,
    refetchAlerts,
    apiLimit,
    storageLimit,
    fileStorageLimit,
    sortedLimits,
    criticalLimits,
    trendChartData,
    trendSeries,
    predictions,
    isRefreshing,
    isStale,
    consecutiveFailures,
    connectionLost,
    sectionErrors,
    showErrorDetails,
    toggleErrorDetails,
    retryFailed,
    autoRefresh,
    setAutoRefresh,
    handleRefresh,
    openApexJobs,
    openingApexJobs,
    openApexJobsError,
    orgHealthStatus,
  };
}
