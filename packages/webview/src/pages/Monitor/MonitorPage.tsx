import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, m } from 'framer-motion';
import {
  RefreshCw,
  Clock,
  Activity,
  AlertTriangle,
  WifiOff,
  Plug,
  CircleDashed,
  ExternalLink,
} from 'lucide-react';
import { useOrgStore, selectSelectedOrg } from '../../stores/useOrgStore';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { useAppStore } from '../../stores/useAppStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { EmptyState } from '../../components/ui/EmptyState';
import { useAnomalyScan } from '../../hooks/useAIFeatures';
import { cn } from '../../theme';
import { ORG_TYPE_STYLES, ORG_TYPE_STYLE_DEFAULT } from '../../theme/orgStyles';
import { orgTypeLabel } from '../../utils/orgFormatters';
import { runWritingSentence } from '../../utils/runWritingWords';
import { Badge } from '../../components/ui/Badge';
import { OrgDropdown } from '../../components/ui/OrgDropdown';
import { Button } from '../../components/ui/Button';
import { Skeleton } from '../../components/ui/Skeleton';
import { SkeletonTable } from '../../components/ui/SkeletonTable';
import { SkeletonPanel } from '../../components/ui/SkeletonPanel';
import { AlertsPanel } from './AlertsPanel';
import { PredictionsTile } from './PredictionsTile';
import { useMonitorPageData } from './useMonitorPageData';
import { LiveOperationsPanel } from './LiveOperationsPanel';
import { StorageBreakdownPanel } from './StorageBreakdownPanel';
import { DeploymentTimeline } from './DeploymentTimeline';
import { ApiUsagePanel } from './ApiUsagePanel';
import { ErrorLogsPanel } from './ErrorLogsPanel';
import { RefreshPanel } from './RefreshPanel';
import type { SandboxRefreshData } from './RefreshPanel';
import { AfterRefreshBanner, recentRefreshOf } from './RefreshRecovery';
import { HealthCheckPanel } from './HealthCheckPanel';
import { AlertHistoryPanel } from './AlertHistoryPanel';
import { MonitorKpiRow } from './MonitorKpiRow';
import { MonitorOrgInfoBar } from './MonitorOrgInfoBar';
import { MonitorTrendsJobsRow } from './MonitorTrendsJobsRow';
import { MonitorLimitsSection } from './MonitorLimitsSection';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useMessageListener } from '../../hooks/useMessageBus';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useHeldFailure } from '../../hooks/useHeldFailure';
import type {
  JobInsight,
  SalesforceOrg,
  LiveOperationSnapshot,
  LiveOperationsChanged,
  ExecutionAbortResponse,
  SyncRunControlAnswer,
} from '@sandforge/shared';
import { bannerHintOf, registeredOrgType, orgDisplayName, translateError } from '@sandforge/shared';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';
import { jobInsightWords } from './jobInsightWords';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';

/* Re-export so existing importers (`JobsTable`, `useMonitorPageData`) keep working. */
export type { JobDisplayInfo } from './monitorUtils';

/** How long a Forge run taken up from Live Operations is waited on: its answer comes once it ends. */
const RESUMED_RUN_WAIT_MS = 24 * 60 * 60 * 1000;

/** The code of a run the user's cancel stopped. */
const RUN_CANCELLED = 'RUN_CANCELLED';

/** The refusals to take a Forge run up that Live Operations says in its own words. */
const RESUME_REFUSAL_KEYS: Readonly<Record<string, string>> = {
  RESUME_TARGET_UNREAD: 'monitor.liveOps.resumeTargetUnread',
  JOURNAL_UNAVAILABLE: 'monitor.liveOps.journalUnavailable',
};

/**
 * The refusals whose own words the notification carries after the page's:
 * a journal that could not be opened is named with its folder and what the
 * disk said, which lift it each their own way; the guard says which org it
 * refused, and a clone's owner mapping, which user.
 */
const RESUME_REFUSALS_SAID_BY_HOST: ReadonlySet<string> = new Set([
  'JOURNAL_UNAVAILABLE',
  'GUARD_BLOCKED',
  'OWNER_MAP_INACTIVE',
]);

/**
 * The style of an org's badge, by the type it is registered as once its
 * edition is read: a Developer Edition an earlier build registered as a
 * production org wore the red of one.
 */
function orgBadgeStyle(org: SalesforceOrg): string {
  return (
    ORG_TYPE_STYLES[registeredOrgType(org.orgType, org.metadata?.edition)] ?? ORG_TYPE_STYLE_DEFAULT
  );
}

/** What an insight says of the org's jobs, then what it rests on. */
const InsightText: React.FC<{ insight: JobInsight }> = ({ insight }) => {
  const { t } = useTranslation();
  const { title, detail } = jobInsightWords(t, insight);
  return (
    <>
      <span className="text-sm font-medium text-text-primary">{title}</span>
      <span className="text-xs text-text-primary ml-2">{detail}</span>
    </>
  );
};

/** Org card for the empty state — click to select. */
const OrgSelectCard: React.FC<{ org: SalesforceOrg; onSelect: (id: string) => void }> = ({
  org,
  onSelect,
}) => {
  const { t } = useTranslation();
  return (
    <button
      className={cn(
        'flex items-center gap-3 rounded-lg border border-subtle bg-surface-1 px-4 py-3',
        'hover:bg-surface-2 hover:border-active transition-all text-left w-full',
      )}
      onClick={() => onSelect(org.id)}
      data-testid={`empty-org-${org.id}`}
    >
      <span
        className={cn(
          'h-2 w-2 rounded-full shrink-0',
          org.status === 'connected' ? 'bg-status-success' : 'bg-text-secondary',
        )}
      />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-text-primary truncate">{orgDisplayName(org)}</div>
        <div className="text-xs text-text-secondary truncate">{org.instanceUrl}</div>
      </div>
      <span
        className={cn(
          'text-[9px] font-bold px-1.5 py-0.5 rounded-sm border shrink-0',
          orgBadgeStyle(org),
        )}
        data-testid={`empty-org-type-${org.id}`}
      >
        {/* The label every other badge shows, in the interface language: the raw
          type, upper-cased, called a Developer Edition PRODUCTION. */}
        {orgTypeLabel(org, t)}
      </span>
    </button>
  );
};

/** Main monitoring dashboard page. */
export const MonitorPage: React.FC = () => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  // Selection propagates: local store for this panel + `org:select` through
  // the broker so the extension updates the status bar and broadcasts
  // `org:selected` to the sidebar and every other panel.
  const selectOrgLocal = useOrgStore((s) => s.selectOrg);
  const selectOrg = useCallback(
    (id: string | null) => {
      selectOrgLocal(id);
      if (id) sendBridgeMessage('org:select', { orgId: id });
    },
    [selectOrgLocal],
  );
  // Reactive selector — subscribing to the `selectedOrg` *method* would return
  // a stable function reference and never notify on org changes.
  const currentOrg = useOrgStore(selectSelectedOrg);

  const anomalyScan = useAnomalyScan();

  const {
    loading,
    error,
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
  } = useMonitorPageData();
  // What failed stays said while Retry reads the dashboard again, and Retry
  // with it: the banner went as it was pressed, and the keyboard with it. Of
  // the org shown alone: another one picked reads its own.
  const failure = useMemo(
    () => (error ? { orgId: selectedOrgId, message: error } : null),
    [error, selectedOrgId],
  );
  const heldFailure = useHeldFailure(failure, loading);
  const shownError = heldFailure?.orgId === selectedOrgId ? heldFailure.message : null;
  const errorHint = useMemo(
    () => (shownError ? bannerHintOf(shownError, null) : null),
    [shownError],
  );

  /**
   * The insights the band shows, split by what they may do. Filtered here
   * rather than in the producer: the extension reports what it found at the
   * severity it found it at, and the page decides what a user is interrupted
   * for. Critical takes red, warning takes amber, info is not banded.
   */
  const criticalInsights = (jobInsights ?? []).filter((insight) => insight.severity === 'critical');
  const warningInsights = (jobInsights ?? []).filter((insight) => insight.severity === 'warning');

  // Live operations tracking
  const liveOpsQuery = useBridgeQuery<{ operations: LiveOperationSnapshot[] }>(
    'monitor:live-operations',
    undefined,
    { responseType: 'monitor:live-operations:response', skip: !selectedOrgId },
  );
  /*
   * The list as the extension pushes it while it changes: a run registered,
   * its progress, its end. Read once, then on a dashboard refresh alone, a
   * Monitor opened before a run started never listed it, and one opened
   * during a run kept it Running, with its Cancel, once it had ended. The
   * newer of the two is shown: an answer to the query read after a push
   * replaces it.
   */
  const [pushedLiveOps, setPushedLiveOps] = useState<LiveOperationSnapshot[] | null>(null);
  useMessageListener<LiveOperationsChanged>('monitor:live-operations:changed', (msg) =>
    setPushedLiveOps(msg.payload.operations),
  );
  /*
   * The refreshes of the org shown, read here for the panel that lists them
   * and for the band that leads the dashboard after a recent one: each read
   * asks the org who it is, and the two used to ask it apart.
   */
  const sandboxRefreshQuery = useBridgeQuery<SandboxRefreshData>(
    'monitor:sandbox-refresh',
    selectedOrgId ? { orgId: selectedOrgId } : undefined,
    {
      responseType: 'monitor:sandbox-refresh:response',
      skip: !selectedOrgId,
      dropOnChange: true,
    },
  );
  const recentRefresh = recentRefreshOf(sandboxRefreshQuery.data?.detected ?? []);
  /*
   * Where the recovery of the org shown stands, asked once a recent refresh
   * leads, from what this machine keeps (the org is not read): one a person
   * finished leads the dashboard no more, as it no longer leads Home or the
   * launcher. Read as far as the band needs, an answer of another org none.
   */
  const recoveryQuery = useBridgeQuery<{ status?: { orgId?: unknown; finishedAt?: unknown } }>(
    'recovery:status',
    selectedOrgId ? { orgId: selectedOrgId } : undefined,
    {
      responseType: 'recovery:status:response',
      skip: !selectedOrgId || recentRefresh === undefined,
    },
  );
  const recoveryStatus = recoveryQuery.data?.status;
  const recoveryFinished =
    recoveryStatus?.orgId === selectedOrgId && typeof recoveryStatus?.finishedAt === 'string';
  const queriedLiveOps = liveOpsQuery.data;
  useEffect(() => {
    setPushedLiveOps(null);
  }, [queriedLiveOps]);
  const liveOperations = pushedLiveOps ?? queriedLiveOps?.operations ?? [];
  const refetchLiveOps = liveOpsQuery.refetch;
  const addNotification = useNotificationStore((s) => s.addNotification);

  /*
   * Cancel goes out on `execution:abort`, the channel that reaches the
   * AbortController Seed and Sync register for their runs; the Seed page's own
   * Cancel uses it. The reply is read: a run the extension cannot find is
   * refused, and a click must not go unanswered. The list is read again either
   * way, so a stopped run does not stay listed as running.
   */
  const abortMutation = useBridgeMutation<ExecutionAbortResponse['payload']>('execution:abort', {
    responseType: 'execution:abort:response',
  });
  const abortReply = abortMutation.data;
  const abortError = abortMutation.error;
  useEffect(() => {
    if (!abortReply && !abortError) return;
    if (abortError || !abortReply?.success) {
      addNotification({
        level: 'warning',
        category: 'monitor',
        title: t('monitor.liveOps.cancelRefused'),
        message: t('monitor.liveOps.cancelRefusedDetail'),
      });
    }
    refetchLiveOps();
  }, [abortReply, abortError, addNotification, refetchLiveOps, t]);

  /*
   * Pause and resume go out on `sync:pause` and `sync:resume`, the channels
   * the Sync page uses: a Sync run is the one run Live Operations can pause,
   * and the panel offers it on no other. The answer is read as the cancel's
   * is: a refusal is said, and the list is read again either way, so the row
   * shows the status the run is now in.
   */
  const pauseMutation = useBridgeMutation<SyncRunControlAnswer>('sync:pause');
  const resumeMutation = useBridgeMutation<SyncRunControlAnswer>('sync:resume');
  const controlReply = pauseMutation.data ?? resumeMutation.data;
  const controlError = pauseMutation.error ?? resumeMutation.error;
  useEffect(() => {
    if (!controlReply && !controlError) return;
    if (controlError || !controlReply?.success) {
      addNotification({
        level: 'warning',
        category: 'monitor',
        title: t('common.runPauseRefused'),
        message: t('common.runPauseRefusedDetail'),
      });
    }
    refetchLiveOps();
  }, [controlReply, controlError, addNotification, refetchLiveOps, t]);
  const pauseRun = pauseMutation.mutate;
  const resumeRun = resumeMutation.mutate;

  /*
   * A Forge clone that stopped part way is taken up from here as from the
   * Forge page: `forge:resume-run`, answered as a clone is, once it ends. The
   * run is listed again as it goes; a refusal before it starts — its org or
   * its setup no longer what it was — is said in a notification.
   */
  const resumeRunMutation = useBridgeMutation<unknown>('forge:resume-run', {
    responseType: 'forge:execute:response',
    errorType: 'forge:execute:error',
    timeoutMs: RESUMED_RUN_WAIT_MS,
  });
  const resumeRunCode = resumeRunMutation.errorCode;
  const resumeRunError = resumeRunMutation.error;
  const resumeRunWriting = resumeRunMutation.errorPayload?.writing;
  // Taken up, the run then wrote and stopped, or was cancelled: no refusal.
  const resumeRunBegan =
    resumeRunMutation.errorPayload?.result !== undefined || resumeRunCode === RUN_CANCELLED;
  useEffect(() => {
    if (!resumeRunCode || resumeRunBegan) return;
    const own = RESUME_REFUSAL_KEYS[resumeRunCode];
    // As the Forge page explains it: known by four codes, one asked while
    // another run was under way, or declined at Production Guard, showed
    // nothing at all. The next step it gives may be on Forge's Review: here
    // the run is still listed, with its Resume.
    const said =
      own ?? translateError('', { code: resumeRunCode, module: 'forge' })?.explanationKey;
    const hostSaid =
      said === undefined || RESUME_REFUSALS_SAID_BY_HOST.has(resumeRunCode) ? resumeRunError : null;
    // Waiting for a run still at work: which one, and how to stop it.
    const message =
      runWritingSentence(resumeRunWriting, t) ??
      [said ? t(said) : null, hostSaid].filter(Boolean).join(' ');
    if (!message) return;
    addNotification({
      level: 'warning',
      category: 'monitor',
      title: t('monitor.liveOps.resumeRunRefused'),
      message,
    });
  }, [resumeRunCode, resumeRunBegan, resumeRunError, resumeRunWriting, addNotification, t]);
  const resumeForgeRun = resumeRunMutation.mutate;
  const resetPause = pauseMutation.reset;
  const resetResume = resumeMutation.reset;

  /*
   * The list is read again on each dashboard refresh, manual or automatic, so
   * progress does not stay as it was when the dashboard opened. The first
   * refresh is skipped: the query has just sent its own request.
   */
  const liveOpsReadFor = useRef<string | null>(null);
  useEffect(() => {
    if (!lastUpdated) return;
    if (liveOpsReadFor.current !== null && liveOpsReadFor.current !== lastUpdated) {
      refetchLiveOps();
    }
    liveOpsReadFor.current = lastUpdated;
  }, [lastUpdated, refetchLiveOps]);

  // An anomaly scan is of the org it read: another one picked has none yet.
  const resetScan = anomalyScan.reset;
  const scannedOrgRef = useRef(selectedOrgId);
  useEffect(() => {
    if (scannedOrgRef.current === selectedOrgId) return;
    scannedOrgRef.current = selectedOrgId;
    resetScan();
  }, [selectedOrgId, resetScan]);

  const navigate = useAppStore((s) => s.navigate);
  const connectedOrgs = orgs.filter((o) => o.status === 'connected');

  // ─── Empty state ───────────────────────────────────────────────────────
  if (orgs.length === 0) {
    return (
      <EmptyState
        module="monitor"
        title={t('monitor.emptyState.title')}
        description={t('monitor.emptyState.description')}
        steps={[
          t('emptyState.connectViaSfdx'),
          t('monitor.emptyState.step2'),
          t('monitor.emptyState.step3'),
          t('monitor.emptyState.step4'),
        ]}
        actionLabel={t('emptyState.connectOrg')}
        onAction={() => navigate('orgs')}
      />
    );
  }

  if (!selectedOrgId) {
    return (
      <div
        className="flex flex-col items-center justify-center h-full px-6"
        data-testid="monitor-empty"
      >
        <div className="max-w-md w-full flex flex-col items-center gap-6">
          <div className="w-16 h-16 rounded-2xl bg-surface-1 border border-subtle flex items-center justify-center">
            <Activity className="w-8 h-8 text-text-secondary" />
          </div>
          <div className="text-center">
            <h2 className="text-lg font-semibold text-text-primary mb-1">
              {t('monitor.selectOrg', 'Select an org to monitor')}
            </h2>
            <p className="text-sm text-text-secondary">
              {t(
                'monitor.selectOrgDesc',
                'Choose a connected org to see its live health, limits and jobs.',
              )}
            </p>
          </div>
          {connectedOrgs.length > 0 ? (
            <div className="w-full flex flex-col gap-2">
              {connectedOrgs.map((org) => (
                <OrgSelectCard key={org.id} org={org} onSelect={selectOrg} />
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <Plug className="w-4 h-4" />
              <span>
                {t('monitor.noOrgsHint', 'No connected orgs. Go to Organizations to connect one.')}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ─── Header ────────────────────────────────────────────────────────────
  // Of the skeleton and of the dashboard alike, in the same place: the picker
  // stays under the keyboard while the org it picked is read, and the page has
  // its heading before the first read answers.
  const header = (
    <div className="flex items-center gap-3 flex-wrap">
      {/* Org identity */}
      <div className="flex items-center gap-2 flex-1 min-w-32">
        {currentOrg ? (
          <>
            <span className="h-2.5 w-2.5 rounded-full bg-status-success shrink-0 animate-pulse" />
            {/* The org under observation is what this dashboard is about, so it carries the page's only h1. */}
            <h1 tabIndex={-1} className="text-base font-semibold text-text-primary truncate">
              {orgDisplayName(currentOrg)}
            </h1>
            <span
              className={cn(
                'text-[9px] font-bold px-1.5 py-0.5 rounded-sm border shrink-0',
                orgBadgeStyle(currentOrg),
              )}
              data-testid="monitor-org-type"
            >
              {orgTypeLabel(currentOrg, t)}
            </span>
          </>
        ) : (
          <h1 tabIndex={-1} className="text-base font-semibold text-text-primary truncate">
            {t('nav.monitor')}
          </h1>
        )}
        {orgInfo && (
          <span className="text-xs text-text-secondary hidden sm:inline">
            {orgInfo.edition} &middot; {orgInfo.instanceName} &middot; API v{orgInfo.apiVersion}
          </span>
        )}
      </div>

      {/* Actions. They wrap under the org's name in a narrow panel: the
          picker alone takes most of the width of a side column. */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Another org is picked here, as on DataOps and Checkpoints: the
            list of orgs showed only while none was selected, and watching
            another meant going through the launcher. */}
        <OrgDropdown
          value={selectedOrgId}
          onChange={selectOrg}
          orgs={orgs}
          ariaLabel={t('monitor.orgPicker')}
          testId="monitor-org"
          className="min-w-48"
        />
        {/* No countdown to a reset here: it counted down to midnight
            Pacific beside the API calls, which Salesforce counts over a
            rolling 24 hours, and nothing resets at that moment. */}
        {lastUpdatedStr && (
          <span className="text-xs text-text-secondary" data-testid="monitor-read-age">
            {t('monitor.staleData', { age: lastUpdatedStr })}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={handleRefresh}
          disabled={loading}
          // Taking `disabled` under the Enter that pressed it, it handed the
          // focus to <body>: it stays focusable, and ignores a press while
          // the read it started runs.
          focusableWhenDisabled
          aria-label={t('monitor.refresh')}
          data-testid="refresh-btn"
        >
          <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
        </Button>
        <Button
          variant={autoRefresh ? 'primary' : 'ghost'}
          size="sm"
          onClick={() => setAutoRefresh(!autoRefresh)}
          aria-label={t('monitor.autoRefresh')}
          aria-pressed={autoRefresh}
          data-testid="auto-refresh-toggle"
        >
          <Clock className="w-3.5 h-3.5" />
        </Button>
      </div>
    </div>
  );

  // ─── Loading skeleton ──────────────────────────────────────────────────
  if (loading && !lastUpdated && !shownError) {
    return (
      <div className="flex flex-col gap-4 p-6 w-full" data-testid="monitor-loading">
        {header}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} variant="rect" height="110px" />
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <SkeletonPanel sections={2} />
          <SkeletonTable rows={4} columns={3} />
        </div>
        <SkeletonPanel sections={1} />
      </div>
    );
  }

  // ─── Dashboard ─────────────────────────────────────────────────────────
  // A read that failed with nothing held is no figure at all: drawn, the
  // limits and the jobs said 0 of an org that never answered.
  const nothingRead = lastUpdated === null && shownError !== null;
  return (
    <div className="flex flex-col gap-4 p-6 w-full" data-testid="monitor-page">
      {header}

      {/* A sandbox refreshed this week leads the dashboard with the way back
          into service: its data is gone, and every figure below is the new
          org's. */}
      {currentOrg && recentRefresh && !recoveryFinished && (
        <AfterRefreshBanner alias={orgDisplayName(currentOrg)} refresh={recentRefresh} />
      )}

      <ModuleHowTo module="monitor" />

      {/* ── Connection lost warning ── */}
      {connectionLost && (
        <div
          className="flex items-center gap-2 p-3 bg-status-warning/10 border border-status-warning/20 rounded-md"
          data-testid="connection-lost-warning"
        >
          <WifiOff className="h-4 w-4 text-status-warning shrink-0" />
          <span className="flex-1 text-sm text-status-warning">
            {t('monitor.connectionLost', {
              defaultValue: 'Connection lost. Auto-refresh failed {{count}} times.',
              count: consecutiveFailures,
            })}
          </span>
          <Button
            ref={keyboardGoesOn}
            size="sm"
            variant="secondary"
            loading={loading}
            onClick={handleRefresh}
          >
            {t('common.tryReconnect', 'Try Reconnect')}
          </Button>
        </div>
      )}

      {/* ── Error retry banner ── */}
      {shownError && !connectionLost && (
        <div
          className="flex items-center gap-2 p-3 bg-status-error/10 border border-status-error/20 rounded-md"
          data-testid="monitor-error"
        >
          <AlertTriangle className="h-4 w-4 text-status-error shrink-0" />
          <span className="flex-1 text-sm text-status-error">
            {t('monitor.refreshFailed', 'Failed to refresh dashboard data')}
          </span>
          <Button
            size="sm"
            variant="secondary"
            loading={loading}
            focusableWhenDisabled
            onClick={retryFailed}
            ref={keyboardGoesOn}
            data-testid="error-retry-btn"
          >
            {t('monitor.retry', 'Retry')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={toggleErrorDetails}
            data-testid="error-details-btn"
          >
            {t('monitor.details', 'Details')}
          </Button>
        </div>
      )}
      {/* What stopped the refresh and what to do, when the catalogue knows it:
          an org whose edition has no API answered the first call with a code
          the banner above did not say. */}
      {shownError && !connectionLost && errorHint && (
        <ErrorExplanation hint={errorHint} className="text-xs" />
      )}

      {/* ── Error details (expandable) ── */}
      {showErrorDetails && Object.keys(sectionErrors).length > 0 && (
        <div
          className="rounded-md border border-status-error/10 bg-surface-1 p-3 text-xs text-status-error"
          data-testid="error-details-panel"
        >
          {Object.entries(sectionErrors).map(([section, msg]) => (
            <div key={section} className="flex gap-2">
              <span className="font-medium text-text-secondary">{section}:</span>
              <span>{msg}</span>
            </div>
          ))}
        </div>
      )}

      {/* ── Stale data indicator ── */}
      {isStale && !error && (
        <div className="flex items-center gap-2" data-testid="stale-data-indicator">
          <span
            className="cursor-pointer"
            onClick={handleRefresh}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') handleRefresh();
            }}
            data-testid="stale-data-badge"
          >
            <Badge variant="warning">
              {/* The age the header gives, in the same words: the two said
                  "5555h ago" and "Data is 333315m old" of one read. */}
              {t('monitor.staleData', { age: lastUpdatedStr })}
              {' — '}
              {t('monitor.refreshNow', 'Refresh now')}
            </Badge>
          </span>
        </div>
      )}

      {/* ── Job Insights ──

          The band reads `jobInsights`, which MonitorOpsHandler computes from
          the AsyncApexJob window it already fetched, plus what its earlier
          refreshes saw of the same jobs. No extra org call.

          An empty band is the one thing this surface must never render: no
          rows reads as "no problem", and that reassurance has to be earned.
          So the page states which situation it is in:
          - no verdict received (no payload yet, a failed first refresh, or a
            payload without the field): nothing is known, and it says so;
          - something to report: critical rows in red, warnings in amber;
          - nothing ran;
          - nothing wrong across N jobs, with its denominator printed.

          A warning never borrows the red, and never gets an action. Only a
          critical `stuck` row, a stall the extension proved from a batch
          counter that stood still under observation, carries one: a link to
          the org's Setup > Apex Jobs page, where the job can be aborted.
          SandForge aborts nothing itself (AsyncApexJob is not updateable), so
          the link asks for no confirmation, and a failed open shows as an
          error. The stall detection never names a scheduled job, which that
          page does not abort. ── */}
      {jobInsights === null ? (
        <div
          data-testid="monitor-job-insights-unknown"
          className="flex items-center gap-3 rounded-lg border border-dashed border-subtle bg-surface-1 px-4 py-2"
        >
          <CircleDashed className="w-4 h-4 text-text-secondary shrink-0" />
          {/* Named: a bare "No data available" sat above KPIs full of data. */}
          <span className="text-sm text-text-secondary">{t('monitor.jobInsightsUnknown')}</span>
        </div>
      ) : criticalInsights.length > 0 || warningInsights.length > 0 ? (
        <div className="flex flex-col gap-2" data-testid="monitor-job-insights">
          {criticalInsights.map((insight, idx) => (
            <div
              key={`critical-${insight.type}-${idx}`}
              data-testid="monitor-job-insight-critical"
              className="flex items-center gap-3 rounded-lg border border-status-error/30 bg-status-error/5 px-4 py-2"
            >
              <AlertTriangle className="w-4 h-4 text-status-error shrink-0" />
              <div className="flex-1 min-w-0">
                <InsightText insight={insight} />
              </div>
              {insight.type === 'stuck' && insight.affectedJobs.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<ExternalLink className="w-3.5 h-3.5" />}
                  loading={openingApexJobs}
                  onClick={openApexJobs}
                >
                  {t('monitor.openApexJobs')}
                </Button>
              )}
            </div>
          ))}
          {openApexJobsError !== null && (
            <p
              role="alert"
              data-testid="monitor-open-apex-jobs-error"
              className="rounded-lg border border-status-error/30 bg-status-error/5 px-4 py-2 text-xs text-status-error"
            >
              {openApexJobsError}
            </p>
          )}
          {warningInsights.map((insight, idx) => (
            <div
              key={`warning-${insight.type}-${idx}`}
              data-testid="monitor-job-insight-warning"
              className="flex items-center gap-3 rounded-lg border border-status-warning/30 bg-status-warning/5 px-4 py-2"
            >
              <Clock className="w-4 h-4 text-status-warning shrink-0" />
              <div className="flex-1 min-w-0">
                <InsightText insight={insight} />
              </div>
            </div>
          ))}
        </div>
      ) : jobs.length === 0 ? (
        <div
          data-testid="monitor-job-insights-idle"
          className="flex items-center gap-3 rounded-lg border border-subtle bg-surface-1 px-4 py-2"
        >
          <Clock className="w-4 h-4 text-text-secondary shrink-0" />
          <span className="text-sm text-text-secondary">
            {t('monitor.noJobs', 'No recent jobs')}
          </span>
        </div>
      ) : (
        <div
          data-testid="monitor-job-insights-clear"
          className="flex items-center gap-3 rounded-lg border border-subtle bg-surface-1 px-4 py-2"
        >
          <Activity className="w-4 h-4 text-status-success shrink-0" />
          <span className="text-sm text-text-primary">{t('monitor.apexInsights.noIssues')}</span>
          <span className="text-xs text-text-secondary">
            {t('monitor.jobCount', { count: jobs.length })}
          </span>
        </div>
      )}

      <AnimatePresence mode="wait">
        <m.div
          key="dashboard"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="flex flex-col gap-4 min-w-0"
        >
          {/* ── KPI Row ── */}
          {!nothingRead && (
            <MonitorKpiRow
              orgHealthStatus={orgHealthStatus}
              apiLimit={apiLimit}
              storageLimit={storageLimit}
              fileStorageLimit={fileStorageLimit}
              trends={trends}
              activeAlertsCount={activeAlertsCount}
              isRefreshing={isRefreshing}
            />
          )}

          {/* ── Live Operations ── */}
          {liveOperations.length > 0 && (
            <div
              className="rounded-lg border border-status-info/20 bg-surface-1 p-4"
              data-testid="live-ops-section"
            >
              <LiveOperationsPanel
                operations={liveOperations}
                onCancel={(opId) => abortMutation.mutate({ operationId: opId })}
                // Each clears the other's answer, so the one read is the last asked.
                onPause={(opId) => {
                  resetResume();
                  pauseRun({ operationId: opId });
                }}
                onResume={(opId) => {
                  resetPause();
                  resumeRun({ operationId: opId });
                }}
                onResumeRun={(forgeId) => {
                  resumeForgeRun({ forgeId });
                  refetchLiveOps();
                }}
              />
            </div>
          )}

          {/* ── Org Info Panel (compact, right after KPIs) ── */}
          {orgInfo && <MonitorOrgInfoBar orgInfo={orgInfo} />}

          {/* ── Storage Breakdown ── */}
          <StorageBreakdownPanel />

          {/* ── Two-column: Trends + Jobs ── */}
          {!nothingRead && (
            <MonitorTrendsJobsRow
              sortedLimits={sortedLimits}
              trends={trends}
              trendChartData={trendChartData}
              trendSeries={trendSeries}
              jobs={jobs}
              jobsTruncated={jobsTruncated}
              jobsLoading={loading}
              isRefreshing={isRefreshing}
            />
          )}

          {/* ── Governor Limits ── */}
          {!nothingRead && (
            <MonitorLimitsSection
              sortedLimits={sortedLimits}
              criticalLimits={criticalLimits}
              isRefreshing={isRefreshing}
              anomalyScan={anomalyScan}
            />
          )}

          {/* ── API Usage Breakdown ── */}
          <ApiUsagePanel />

          {/* ── Deployment Timeline ── */}
          <DeploymentTimeline />

          {/* ── Service Panels ──
              Active Sessions and Apex Insights sat here. The first listed
              the org's usernames and IP addresses, which nothing in SandForge
              acts on; the second estimated SOQL, DML and heap from the size
              of each debug log and called a 50 kB log critical. */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ErrorLogsPanel />
            <RefreshPanel data={sandboxRefreshQuery.data} loading={sandboxRefreshQuery.loading} />
          </div>
          {!nothingRead && <HealthCheckPanel orgHealthStatus={orgHealthStatus} />}

          {/* ── Bottom row: Predictions + Alerts ── */}
          {(predictions.length > 0 || activeAlertsCount > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-lg border border-subtle bg-surface-1 p-4">
                <PredictionsTile predictions={predictions} />
              </div>
              <div className="rounded-lg border border-subtle bg-surface-1 p-4">
                <AlertsPanel alerts={alerts} onAlertsChanged={refetchAlerts} />
              </div>
            </div>
          )}

          {/* ── Alert History ──
              Governance closed the page: its MFA, password and code coverage
              rules read nothing `/limits` measures, and its API and storage
              rules said again what the health check says. */}
          <div className="rounded-lg border border-subtle bg-surface-1 p-4">
            <AlertHistoryPanel history={alertHistory} />
          </div>
        </m.div>
      </AnimatePresence>
    </div>
  );
};
