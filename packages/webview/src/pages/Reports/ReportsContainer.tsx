import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AuditAction,
  GeneratedReport,
  ReportsAuditResponse,
  ReportsInventoryResponse,
  ReportsLineageResponse,
} from '@sandforge/shared';
import { AUDIT_TRAIL_LIMIT, localDay, orgDisplayName } from '@sandforge/shared';

import { ReportsPage } from './ReportsPage';
import type { RunsSummary } from './ReportsPage';
import type { AuditExportFormat, AuditFilter } from './AuditTrailViewer';
import { auditTrailCsv, auditTrailJson } from './auditTrailExport';
import type { AuditExportFilter } from './auditTrailExport';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFileSave } from '../../hooks/useFileSave';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useWebviewPersistedState } from '../../hooks/useWebviewPersistedState';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import type { InThisOrgProps } from './InThisOrg';

/** What `reports:list:response` carries. */
interface ReportsPayload {
  reports: GeneratedReport[];
  summary: RunsSummary;
}

/** What `reports:audit:response` carries. */
type AuditPayload = ReportsAuditResponse['payload'];

/** What `reports:lineage:response` carries. */
type LineagePayload = ReportsLineageResponse['payload'];

/** What `reports:inventory:response` carries. */
type InventoryPayload = ReportsInventoryResponse['payload'];

/** Audit entries asked for at first, and added by each "show more". */
const AUDIT_PAGE_SIZE = 100;

/** An export asked for, waiting on the entries it is made of. */
interface PendingAuditExport {
  format: AuditExportFormat;
  filter: AuditExportFilter;
}

/**
 * Gives {@link ReportsPage} its data sources.
 *
 * The page has always been presentational, and `PanelRouter` mounted it with
 * no props at all — so every tab said "not wired yet", correctly. The data it
 * needed was never missing: Forge and Sync have each been storing their runs
 * since they shipped, and `reports:list` reads them. Each read says whether it
 * is still going, so a tab waiting for its answer says it is loading.
 *
 * The audit trail and the lineage are read the same way, from what every path
 * that writes to an org records when its run ends: `reports:audit` pages the
 * trail, filtered on the host by module and org, and `reports:lineage` answers
 * the latest run's graph, or the one picked from the runs it keeps.
 *
 * An export of the trail asks for every entry the filters match, as many as
 * the trail keeps, in a request of its own: the page on screen holds the
 * first hundred, and a file of those alone would read as the whole trail.
 * The action picked on the tab, which the host does not filter by, narrows
 * them here, as it narrows the list.
 */
export const ReportsContainer: React.FC = () => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore((s) => s.addNotification);
  // The hook queries on mount by default; the histories only change when a run
  // finishes, so reopening the panel is what re-reads them.
  const {
    data,
    error,
    loading,
    refetch: readReportsAgain,
  } = useBridgeQuery<ReportsPayload>('reports:list', undefined, {
    responseType: 'reports:list:response',
  });
  const { save } = useFileSave();

  // Kept in the panel's webview state, as the page's tab is: the panel is
  // rebuilt from its shell each time it is shown again, and an audit read
  // filtered on one org's deletions came back unfiltered.
  const [auditFilter, setAuditFilter] = useWebviewPersistedState<AuditFilter>(
    'reportsAuditFilter',
    {},
  );
  const [auditLimit, setAuditLimit] = useWebviewPersistedState(
    'reportsAuditLimit',
    AUDIT_PAGE_SIZE,
  );
  // A new filter or limit is a new payload, which the hook sends again.
  const audit = useBridgeQuery<AuditPayload>('reports:audit', {
    ...auditFilter,
    limit: auditLimit,
  });

  // Its own request, apart from the page's: an answer the page's query took
  // would put every entry on screen, and one the page's filter changed under
  // would be of another part of the trail.
  const auditExport = useBridgeMutation<AuditPayload>('reports:audit', {
    responseType: 'reports:audit:response',
    errorType: 'reports:error',
  });
  const pendingExport = useRef<PendingAuditExport | null>(null);
  const exportedEntries = auditExport.data;
  const exportError = auditExport.error;

  /** Export the trail as filtered: every entry the filters match, not the page. */
  const handleAuditExport = (format: AuditExportFormat, action: AuditAction | undefined): void => {
    pendingExport.current = { format, filter: { ...auditFilter, ...(action ? { action } : {}) } };
    auditExport.mutate({ ...auditFilter, limit: AUDIT_TRAIL_LIMIT });
  };

  useEffect(() => {
    const pending = pendingExport.current;
    if (!pending || !exportedEntries) return;
    pendingExport.current = null;
    const { action } = pending.filter;
    const entries = exportedEntries.entries.filter(
      (e) => action === undefined || e.action === action,
    );
    const now = new Date().toISOString();
    const name = `sandforge-audit-trail-${localDay(now)}`;
    if (pending.format === 'csv') save(`${name}.csv`, auditTrailCsv(entries), ['csv']);
    else save(`${name}.json`, auditTrailJson(entries, pending.filter, now), ['json']);
  }, [exportedEntries, save]);

  useEffect(() => {
    if (!exportError || !pendingExport.current) return;
    pendingExport.current = null;
    addNotification({
      level: 'error',
      title: t('common.export'),
      message: t('reports.auditExportUnreadable', { error: exportError }),
    });
  }, [exportError, addNotification, t]);

  const [lineageRun, setLineageRun] = useWebviewPersistedState<string | undefined>(
    'reportsLineageRun',
    undefined,
  );
  const lineage = useBridgeQuery<LineagePayload>(
    'reports:lineage',
    lineageRun !== undefined ? { operationId: lineageRun } : undefined,
  );

  /*
   * What SandForge left in the selected org, read on this machine alone; a
   * recount, on a click, answers the same with what it read in the org, and
   * is shown in its place until the org or the read changes.
   */
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const selectedOrg = useOrgStore((s) => s.orgs.find((org) => org.id === s.selectedOrgId));
  const navigate = useAppStore((s) => s.navigate);
  const inventory = useBridgeQuery<InventoryPayload>(
    'reports:inventory',
    selectedOrgId ? { orgId: selectedOrgId } : undefined,
    { skip: !selectedOrgId },
  );
  const recount = useBridgeMutation<InventoryPayload>('reports:inventory:recount', {
    responseType: 'reports:inventory:response',
    errorType: 'reports:error',
    timeoutMs: 120_000,
  });
  // The org the last recount was asked of: one of another org is never shown as this one's.
  const recountedOrg = useRef<string | null>(null);
  const recounted =
    recount.data &&
    recountedOrg.current === selectedOrgId &&
    recount.data.inventory.readAt >= (inventory.data?.inventory.readAt ?? '')
      ? recount.data
      : undefined;
  const shownInventory = recounted ?? inventory.data;
  const inThisOrg: InThisOrgProps | undefined =
    selectedOrgId && selectedOrg
      ? {
          org: orgDisplayName(selectedOrg),
          inventory: shownInventory?.inventory,
          loading: inventory.loading,
          ...(inventory.error ? { error: inventory.error } : {}),
          onRetry: inventory.refetch,
          recountRequests: shownInventory?.recountRequests,
          maxRequests: shownInventory?.maxRequests,
          recounting: recount.loading,
          ...(recount.error ? { recountError: recount.error } : {}),
          onRecount: () => {
            recountedOrg.current = selectedOrgId;
            recount.mutate({ orgId: selectedOrgId });
          },
          onExport: () => {
            if (!shownInventory) return;
            const day = localDay(shownInventory.inventory.readAt);
            save(`sandforge-in-this-org-${day}.md`, shownInventory.markdown, ['md']);
          },
          onOpen: (route) => navigate(route),
        }
      : undefined;

  /** Export one report as JSON, saved by the host. */
  const handleExportReport = (id: string): void => {
    const report = data?.reports.find((r) => r.id === id);
    if (!report) return;
    save(`${report.id}.json`, JSON.stringify(report, null, 2), ['json']);
  };

  /** A narrower filter starts again from the newest entries. */
  const handleAuditFilterChange = (filter: AuditFilter): void => {
    setAuditFilter(filter);
    setAuditLimit(AUDIT_PAGE_SIZE);
  };

  const auditProps = {
    auditEntries: audit.data?.entries,
    auditTotal: audit.data?.total,
    auditFacets: audit.data?.facets,
    auditFilter,
    onAuditFilterChange: handleAuditFilterChange,
    onShowMoreAudit: () => setAuditLimit((limit) => limit + AUDIT_PAGE_SIZE),
    onExportAudit: handleAuditExport,
    auditExporting: auditExport.loading,
    auditError: audit.error ?? undefined,
    // A tab is offered while its producer reads, and says so; one with no
    // producer at all is not offered. Each query is sent on mount, so one that
    // has neither answered nor failed is reading — `loading` itself only turns
    // on once the effect that sends it has run, a render after the first.
    auditLoading: audit.loading || (!audit.data && !audit.error),
    // `undefined` until the host answers; `null` once it says nothing is traced.
    lineageData: lineage.data ? lineage.data.lineage : undefined,
    lineageRuns: lineage.data?.runs,
    onSelectLineageRun: setLineageRun,
    lineageError: lineage.error ?? undefined,
    lineageLoading: lineage.loading || (!lineage.data && !lineage.error),
    inThisOrg,
  };

  // A failed read is not an absent producer, nor a read that found nothing:
  // given an empty list, the executions tab said "No reports generated yet"
  // and the tiles counted 0 reports. The tab says the read failed, with a
  // retry, and nothing of an earlier answer is shown as this one's.
  if (error) {
    return <ReportsPage reportsError={error} onRetryReports={readReportsAgain} {...auditProps} />;
  }

  return (
    <ReportsPage
      reports={data?.reports}
      reportsLoading={loading || !data}
      onRetryReports={readReportsAgain}
      analyticsSummary={data?.summary}
      onExportReport={handleExportReport}
      {...auditProps}
    />
  );
};
