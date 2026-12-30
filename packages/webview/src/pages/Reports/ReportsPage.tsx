import React, { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { m } from 'framer-motion';
import type {
  GeneratedReport,
  AuditAction,
  AuditFacets,
  AuditLogEntry,
  DataLineageGraph,
  LineageRunSummary,
} from '@sandforge/shared';
import { PageHeader } from '../../components/ui/PageHeader';
import { PageTabs } from '../../components/ui/PageTabs';
import type { PageTab } from '../../components/ui/PageTabs';
import { BentoGrid, BentoTile } from '../../components/ui/BentoGrid';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { KPICard } from '../../components/ui/KPICard';
import { Select } from '../../components/ui/Select';
import { Spinner } from '../../components/ui/Spinner';
import { fadeIn, staggerContainer, slideUp } from '../../motion/presets';
import { ExecutionReportView } from './ExecutionReportView';
import { AuditTrailViewer } from './AuditTrailViewer';
import type { AuditExportFormat, AuditFilter } from './AuditTrailViewer';
import { LineageGraph } from './reportsPanels';
import { moduleName } from './moduleName';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { formatDuration, localInstant, formatPercent } from '../../utils/formatters';
import { useHeldFailure } from '../../hooks/useHeldFailure';
import { useWebviewPersistedState } from '../../hooks/useWebviewPersistedState';
import { useAppStore } from '../../stores/useAppStore';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';
import { InThisOrg } from './InThisOrg';
import type { InThisOrgProps } from './InThisOrg';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';

/** The figures `reports:list` computes from the runs it lists. */
export interface RunsSummary {
  totalOperations: number;
  /** Percentage of the runs that fully succeeded. */
  successRate: number;
  /** Milliseconds. */
  avgDuration: number;
  errorRate: number;
}

/** ReportsPage component props. */
export interface ReportsPageProps {
  /** Reports to display — the page has no data source of its own. */
  reports?: GeneratedReport[];
  /** Whether the reports and their summary are being read: their two tabs wait for them. */
  reportsLoading?: boolean;
  /** Why the reports and their summary could not be read, when they could not. */
  reportsError?: string;
  /** Read the reports and their summary again. */
  onRetryReports?: () => void;
  analyticsSummary?: RunsSummary;
  auditEntries?: AuditLogEntry[];
  /** Entries the trail holds for the current filter, the page shown or not. */
  auditTotal?: number;
  /** Every module and org of the trail, for its filters. */
  auditFacets?: AuditFacets;
  auditFilter?: AuditFilter;
  onAuditFilterChange?: (filter: AuditFilter) => void;
  onShowMoreAudit?: () => void;
  /** Export the trail as filtered, the action picked on the tab with it. */
  onExportAudit?: (format: AuditExportFormat, action: AuditAction | undefined) => void;
  /** Whether an export of the trail is being made. */
  auditExporting?: boolean;
  /** Why the trail could not be read, when it could not. */
  auditError?: string;
  /** Whether the trail is being read. */
  auditLoading?: boolean;
  /** `null` is a producer saying no run has been traced yet. */
  lineageData?: DataLineageGraph | null;
  /** The runs a lineage is kept for, newest first. */
  lineageRuns?: LineageRunSummary[];
  onSelectLineageRun?: (operationId: string) => void;
  /** Why the lineage could not be read, when it could not. */
  lineageError?: string;
  /** Whether the lineage is being read. */
  lineageLoading?: boolean;
  onSelectReport?: (id: string) => void;
  onExportReport?: (id: string) => void;
  /**
   * What SandForge left in the selected org, and what reads it: absent when
   * no org is selected, and the tab is not offered.
   */
  inThisOrg?: InThisOrgProps;
}

/** What a tab shows while its producer reads what it will show. */
const Loading: React.FC<{ testId: string }> = ({ testId }) => {
  const { t } = useTranslation();
  return (
    <div data-testid={testId} className="py-8">
      <Spinner size="sm" label={t('common.loading')} />
    </div>
  );
};

/**
 * What a tab says when the read it shows could not be made, with the way to
 * make it again when there is one.
 */
const Unreadable: React.FC<{
  testId: string;
  message: string;
  onRetry?: () => void;
  /** The read is on its way again: Retry says so, and stays where the keyboard is. */
  reading?: boolean;
}> = ({ testId, message, onRetry, reading = false }) => {
  const { t } = useTranslation();
  return (
    <div data-testid={testId} className="flex flex-col gap-2">
      <ErrorBanner data-testid={`${testId}-message`} message={message} />
      {onRetry && (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          loading={reading}
          focusableWhenDisabled
          onClick={onRetry}
          ref={keyboardGoesOn}
          data-testid={`${testId}-retry`}
        >
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
};

/**
 * Main reports page with tabbed navigation.
 *
 * Presentational only: every datum arrives through props, from
 * ReportsContainer. It used to fire `reports:list` / `reports:export` on the
 * bridge itself — the broker dropped both as undeclared and the page sat on a
 * 30 s timeout it then swallowed.
 *
 * A prop left `undefined` means no producer supplied it. Rendering the panels
 * anyway once printed four KPI tiles reading 0 / 0 / 0.0 % / 0 — figures with
 * no source behind them, which a reader takes for measurements ("this org ran
 * nothing and fails every operation") rather than for an absent feature. The
 * KPI row only appears once every figure it prints has a source, and a tab
 * whose data has no producer is not offered at all. It used to stay, saying
 * "Coming soon" — and since a producer that has not answered yet leaves its
 * prop undefined too, every tab of the shipped page said "Coming soon" until
 * the host answered, about features it already had. A tab its producer is
 * still reading says so. A producer that answered with nothing — no run
 * recorded, no lineage traced — gets an empty state that says what will
 * appear, and when.
 */
export const ReportsPage: React.FC<ReportsPageProps> = ({
  reports,
  analyticsSummary,
  auditEntries,
  auditTotal,
  auditFacets,
  auditFilter,
  onAuditFilterChange,
  onShowMoreAudit,
  onExportAudit,
  auditExporting,
  auditError,
  lineageData,
  lineageRuns,
  onSelectLineageRun,
  lineageError,
  onSelectReport,
  onExportReport,
  reportsLoading = false,
  reportsError,
  onRetryReports,
  auditLoading = false,
  lineageLoading = false,
  inThisOrg,
}) => {
  const { t } = useTranslation();
  /*
   * Kept in the panel's webview state: the Reports panel is released while
   * hidden and rebuilt from its shell when shown, and a tab picked or a report
   * opened went back to the Executions list each time the user looked at
   * another tab of the editor group.
   */
  const [activeTab, setActiveTab] = useWebviewPersistedState('reportsTab', 'executions');
  const [selectedReportId, setSelectedReportId] = useWebviewPersistedState<string | undefined>(
    'reportsSelected',
    undefined,
  );

  /*
   * The tab another page opened Reports on: Sync's history asks for
   * Executions, where its runs are listed, Automation's for the Audit trail.
   * Read once, as the page opens, so a later visit opens where it was left.
   */
  useEffect(() => {
    const { navigationIntent, clearNavigationIntent } = useAppStore.getState();
    if (navigationIntent?.route !== 'reports') return;
    if (navigationIntent.reportsTab) setActiveTab(navigationIntent.reportsTab);
    clearNavigationIntent();
  }, [setActiveTab]);

  const handleSelectReport = (id: string): void => {
    setSelectedReportId(id);
    onSelectReport?.(id);
  };

  const handleExportReport = (id: string): void => {
    onExportReport?.(id);
  };

  /** The runs a lineage graph is kept for, which an audit entry can open. */
  const runsWithLineage = useMemo(
    () => new Set((lineageRuns ?? []).map((run) => run.operationId)),
    [lineageRuns],
  );

  /**
   * Open the graph of the run an audit entry records, on the lineage tab. The
   * View run pressed goes with the audit tab, and its focus fell to the
   * panel's top: the lineage tab takes it, and says where the keyboard is.
   */
  const handleOpenRun = (operationId: string): void => {
    onSelectLineageRun?.(operationId);
    setActiveTab('lineage');
    document.getElementById('page-tab-btn-lineage')?.focus();
  };

  const reportCount = reports?.length ?? 0;
  const successRate = analyticsSummary?.successRate ?? 0;
  const auditCount = auditTotal ?? auditEntries?.length ?? 0;

  /**
   * Whether each tab has been given something to show. `undefined` means "no
   * producer supplied this", which is not the same as an empty array: `[]` is
   * a measured "nothing to report" and still renders the real view.
   */
  const hasReports = reports !== undefined;
  const hasAudit = auditEntries !== undefined;
  const hasLineage = lineageData !== undefined;
  /**
   * A producer that answered with nothing at all: the trail holds no module,
   * whatever the filter. A filter that matches nothing is not this — the
   * viewer says so itself, under the filter that caused it.
   */
  const auditNothingRecorded =
    hasAudit && auditEntries.length === 0 && (auditFacets?.modules.length ?? 0) === 0;

  /**
   * The tabs a producer feeds: one that has answered, is reading, or said why
   * it could not. The reports and their summary come in one answer: the
   * executions tab says when it failed, where it said "No reports generated
   * yet". The summary has no tab of its own: an Analytics tab printed two of
   * the figures above the tabs again, and the error rate, a hundred minus
   * the success rate.
   */
  // Held while Retry reads them again: the tab said "Loading" as Retry was
  // pressed, and the keyboard went with the button.
  const reportsFailure = useHeldFailure(reportsError ?? null, reportsLoading);
  const reportsFailed = reportsFailure !== null;
  const fedTabs: Array<PageTab & { fed: boolean }> = [
    {
      id: 'executions',
      label: t('reports.executions'),
      icon: 'history',
      fed: hasReports || reportsLoading || reportsFailed,
    },
    {
      id: 'audit',
      label: t('reports.audit'),
      icon: 'shield',
      fed: hasAudit || auditLoading || auditError !== undefined,
    },
    {
      id: 'lineage',
      label: t('reports.lineage'),
      icon: 'project',
      fed: hasLineage || lineageLoading || lineageError !== undefined,
    },
    {
      id: 'inThisOrg',
      label: t('reports.inThisOrg.tab'),
      icon: 'database',
      fed: inThisOrg !== undefined,
    },
  ];
  const tabs: PageTab[] = fedTabs
    .filter((tab) => tab.fed)
    .map(({ id, label, icon }) => ({ id, label, icon }));
  /** The tab picked, or the first one offered when the one picked is gone. */
  const shownTab = tabs.some((tab) => tab.id === activeTab) ? activeTab : (tabs[0]?.id ?? '');

  /**
   * Every KPI tile needs its OWN source — a tile with no source behind it is
   * the same lie in miniature as the row of four this module used to print.
   *
   * Gated per tile rather than all-or-nothing: a figure with a source is
   * shown even when another tile has none, rather than hidden to avoid an
   * invented one.
   */
  const hasMetrics = hasReports || analyticsSummary !== undefined || hasAudit;

  return (
    <m.div
      data-testid="reports-page"
      className="flex flex-col gap-3 p-4"
      variants={fadeIn}
      initial="hidden"
      animate="visible"
    >
      <PageHeader title={t('reports.title')} subtitle={t('moduleSummary.reports')} icon="graph" />
      <ModuleHowTo module="reports" />

      {/* KPI summary row — omitted entirely when nothing feeds it. */}
      {hasMetrics && (
        <m.div
          variants={staggerContainer}
          initial="hidden"
          animate="visible"
          data-testid="reports-kpi-row"
        >
          <BentoGrid columns={4} gap="md">
            {hasReports && (
              <m.div variants={slideUp}>
                <KPICard
                  icon="history"
                  label={t('reports.runs')}
                  value={reportCount}
                  variant="default"
                />
              </m.div>
            )}
            {analyticsSummary !== undefined && (
              <m.div variants={slideUp}>
                <KPICard
                  icon="check"
                  label={t('reports.successRate')}
                  value={formatPercent(successRate, 1)}
                  variant={successRate >= 90 ? 'success' : 'warning'}
                />
              </m.div>
            )}
            {analyticsSummary !== undefined && (
              <m.div variants={slideUp}>
                <KPICard
                  icon="clock"
                  label={t('reports.avgDuration')}
                  value={formatDuration(analyticsSummary.avgDuration)}
                  variant="default"
                />
              </m.div>
            )}
            {hasAudit && (
              <m.div variants={slideUp}>
                <KPICard
                  icon="shield"
                  label={t('reports.auditEntries')}
                  value={auditCount}
                  variant="default"
                />
              </m.div>
            )}
          </BentoGrid>
        </m.div>
      )}

      {tabs.length > 0 && <PageTabs tabs={tabs} activeTab={shownTab} onTabChange={setActiveTab} />}

      <BentoTile className="p-0" hover={false}>
        {tabs.map((tab) => (
          <div
            key={tab.id}
            id={`tabpanel-${tab.id}`}
            role="tabpanel"
            aria-labelledby={`page-tab-btn-${tab.id}`}
            hidden={shownTab !== tab.id}
          >
            {shownTab === tab.id && (
              <div className="p-4">
                {/* Each panel shows the data it was given, or says its producer
                    is still reading it. An empty list here would read as "the
                    report ran and found nothing" before anything was read. */}
                {tab.id === 'executions' &&
                  (reportsFailed ? (
                    <Unreadable
                      testId="reports-executions-error"
                      message={t('reports.reportsUnreadable', { error: reportsFailure })}
                      onRetry={onRetryReports}
                      reading={reportsLoading}
                    />
                  ) : hasReports ? (
                    <ExecutionReportView
                      reports={reports}
                      selectedReportId={selectedReportId}
                      onSelectReport={handleSelectReport}
                      onExport={handleExportReport}
                    />
                  ) : (
                    <Loading testId="reports-executions-loading" />
                  ))}
                {tab.id === 'audit' &&
                  (auditError ? (
                    <ErrorBanner
                      data-testid="reports-audit-error"
                      message={t('reports.auditUnreadable', { error: auditError })}
                    />
                  ) : !hasAudit ? (
                    <Loading testId="reports-audit-loading" />
                  ) : auditNothingRecorded ? (
                    <div data-testid="reports-audit-empty">
                      <EmptyState
                        title={t('reports.auditEmptyTitle')}
                        description={t('reports.auditEmptyDesc')}
                      />
                    </div>
                  ) : (
                    <AuditTrailViewer
                      entries={auditEntries}
                      total={auditTotal}
                      facets={auditFacets}
                      filter={auditFilter}
                      onFilterChange={onAuditFilterChange}
                      onShowMore={onShowMoreAudit}
                      onExport={onExportAudit}
                      exporting={auditExporting}
                      runsWithLineage={runsWithLineage}
                      onOpenRun={onSelectLineageRun ? handleOpenRun : undefined}
                    />
                  ))}
                {tab.id === 'lineage' &&
                  (lineageError ? (
                    <ErrorBanner
                      data-testid="reports-lineage-error"
                      message={t('reports.lineageUnreadable', { error: lineageError })}
                    />
                  ) : !hasLineage ? (
                    <Loading testId="reports-lineage-loading" />
                  ) : lineageData === null ? (
                    <div data-testid="reports-lineage-empty">
                      <EmptyState
                        title={t('reports.lineageEmptyTitle')}
                        description={t('reports.lineageEmptyDesc')}
                      />
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {lineageRuns && lineageRuns.length > 1 && onSelectLineageRun && (
                        <Select
                          data-testid="lineage-run"
                          label={t('reports.lineageRun')}
                          options={lineageRuns.map((run) => ({
                            value: run.operationId,
                            label: [
                              run.action
                                ? t(`reports.auditActions.${run.action}`)
                                : run.module && moduleName(t, run.module),
                              run.targetLabel,
                              localInstant(run.generatedAt),
                            ]
                              .filter(Boolean)
                              .join(' · '),
                          }))}
                          value={lineageData.operationId}
                          onChange={(e) => onSelectLineageRun(e.target.value)}
                        />
                      )}
                      <PartBoundary data-testid="reports-lineage-failed">
                        <PartSuspense fallback={<Loading testId="reports-lineage-loading" />}>
                          <LineageGraph lineage={lineageData} />
                        </PartSuspense>
                      </PartBoundary>
                    </div>
                  ))}
                {tab.id === 'inThisOrg' && inThisOrg && <InThisOrg {...inThisOrg} />}
              </div>
            )}
          </div>
        ))}
      </BentoTile>
    </m.div>
  );
};
