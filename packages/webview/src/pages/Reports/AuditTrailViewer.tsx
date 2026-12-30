import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AuditFacets,
  AuditLogEntry,
  AuditAction,
  AuditObjectCounts,
  AuditOrgReaction,
  AuditOutcome,
  AuditRunContext,
  GuardDecision,
} from '@sandforge/shared';
import { Card, CardBody } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Select } from '../../components/ui/Select';
import { EmptyState } from '../../components/ui/EmptyState';
import { useWebviewPersistedState } from '../../hooks/useWebviewPersistedState';
import { localInstant, formatNumber } from '../../utils/formatters';
import { auditDetailLines } from './auditDetails';
import { moduleName, namesModule } from './moduleName';
import { withColon } from '../../i18n/typography';

/** The module and org a trail is narrowed to. */
export interface AuditFilter {
  module?: string;
  orgId?: string;
}

/** The file formats the trail exports to. */
export type AuditExportFormat = 'csv' | 'json';

/** AuditTrailViewer component props. */
export interface AuditTrailViewerProps {
  entries?: AuditLogEntry[];
  /** Entries the host's filter matches — more than `entries` when a page holds fewer. */
  total?: number;
  /** Every module and org of the trail. Read off `entries` when absent. */
  facets?: AuditFacets;
  /** The host's filter. Without `onFilterChange`, module and org are filtered here. */
  filter?: AuditFilter;
  onFilterChange?: (filter: AuditFilter) => void;
  /** Ask the host for the next entries, when `total` says there are more. */
  onShowMore?: () => void;
  /**
   * Export the trail as filtered: the host's module and org, and the action
   * picked here, which the host does not filter by. Without it, no export is
   * offered.
   */
  onExport?: (format: AuditExportFormat, action: AuditAction | undefined) => void;
  /** Whether an export is being made: its buttons wait for it. */
  exporting?: boolean;
  /**
   * The operation ids a lineage graph is kept for. An entry of one of them
   * offers "View run", which opens that run's graph through `onOpenRun`.
   */
  runsWithLineage?: ReadonlySet<string>;
  /** Open the lineage graph of the run an entry records. */
  onOpenRun?: (operationId: string) => void;
  className?: string;
}

/** Color mapping for audit action categories. */
function getActionVariant(action: AuditAction): BadgeVariant {
  if (action.includes('execute') || action === 'pipeline_run') return 'info';
  if (action.includes('create')) return 'success';
  if (action.includes('delete') || action === 'org_disconnect') return 'error';
  if (action.includes('update') || action === 'settings_change') return 'warning';
  return 'default';
}

/** A run the user stopped reads in the neutral colour Home gives a cancelled operation. */
const OUTCOME_VARIANTS: Record<AuditOutcome, BadgeVariant> = {
  success: 'success',
  partial: 'warning',
  failure: 'error',
  stopped: 'warning',
  cancelled: 'default',
  // Sent and left running in the org: its end is read there, not here.
  unsettled: 'warning',
};

/** A pass needs no attention; a person's answer, or a refusal, does. */
const GUARD_VARIANTS: Record<GuardDecision, BadgeVariant> = {
  allowed: 'default',
  confirmed: 'info',
  declined: 'warning',
  refused: 'error',
};

/**
 * The columns of an object's counts, in the order a line reads them. The
 * records written without a field the target refused follow what was
 * written, among which they are counted; the run's
 * results say which refused each field, the entry only how many records went
 * without one. So do the records a stopped run wrote and left unfinished — a
 * lookup its second pass would have filled, a status it set aside — and
 * those whose lookup or status the target refused once the run set it. The
 * records the org took back itself with what the run deleted — a permission
 * set license with its last set — follow the deleted, among which they are
 * not counted; those a restore brought back from the recycle bin come after
 * them, among the updated too when it wrote them over. Of the
 * failed, those a call may have written before its answer was lost follow
 * them: they may be in the org all the same. What the run never sent comes
 * last —
 * kept from the target by its cancel, or by the failure it ended on: neither
 * written nor failed.
 */
const COUNT_COLUMNS = [
  'created',
  'updated',
  'upserted',
  'writtenWithoutFields',
  'lookupsLeftEmpty',
  'lookupsNotFilled',
  'statusesNotGivenBack',
  'statusesNotApplied',
  'deleted',
  'goneWithTheRun',
  'broughtBack',
  'failed',
  'mayHaveBeenWritten',
  'notSent',
] as const;

/** The kinds of automation an entry counts as firing on insert, in the order a line names them. */
const FIRED_KINDS = ['flow', 'trigger', 'process', 'workflowRule'] as const;

/** The org an entry is listed with: its own, or the one its alias has named at another time. */
const listedOrg = (entry: AuditLogEntry): string | undefined => entry.likelyOrgId ?? entry.orgId;

/** Modules and orgs read off the entries themselves, for a caller that gives none. */
function facetsOf(entries: readonly AuditLogEntry[]): AuditFacets {
  const orgs = new Map<string, string | undefined>();
  for (const entry of entries) {
    const orgId = listedOrg(entry);
    if (orgId !== undefined && !orgs.has(orgId)) orgs.set(orgId, entry.orgAlias);
  }
  return {
    modules: [...new Set(entries.map((e) => e.module))],
    orgs: [...orgs].map(([orgId, orgAlias]) => ({ orgId, orgAlias })),
  };
}

/**
 * The runs that wrote to an org, newest first: what each did per object, in
 * counts, the org it wrote, where the records came from, how it ended and what
 * Production Guard decided about it — and, for a run that says it, how it was
 * set up and let through, and the user it wrote as, by a hash.
 *
 * The trail leaves the extension as a CSV or a JSON file, filtered as it is
 * shown (`onExport`): the whole of it the filters match, not the page.
 *
 * Module and org are the host's filters when it takes them (`onFilterChange`),
 * so a filter reaches past the page on screen; the action filter narrows what
 * is on screen.
 */
export const AuditTrailViewer: React.FC<AuditTrailViewerProps> = ({
  entries,
  total,
  facets,
  filter,
  onFilterChange,
  onShowMore,
  onExport,
  exporting = false,
  runsWithLineage,
  onOpenRun,
  className,
}) => {
  const { t } = useTranslation();
  // Kept with the filters the extension reads, across the panel's rebuild.
  const [actionFilter, setActionFilter] = useWebviewPersistedState('reportsAuditAction', '');
  const [localFilter, setLocalFilter] = useState<AuditFilter>({});
  const activeFilter = useMemo<AuditFilter>(
    () => (onFilterChange ? (filter ?? {}) : localFilter),
    [onFilterChange, filter, localFilter],
  );
  const changeFilter = onFilterChange ?? setLocalFilter;

  const offered = useMemo(() => facets ?? facetsOf(entries ?? []), [facets, entries]);

  const actions = useMemo(() => {
    if (!entries) return [];
    return [...new Set(entries.map((e) => e.action))];
  }, [entries]);

  const filteredEntries = useMemo(() => {
    if (!entries) return [];
    return entries.filter((e) => {
      if (actionFilter && e.action !== actionFilter) return false;
      // The host already filtered module and org when it took the filter.
      if (!onFilterChange) {
        if (activeFilter.module && e.module !== activeFilter.module) return false;
        if (activeFilter.orgId && listedOrg(e) !== activeFilter.orgId) return false;
      }
      return true;
    });
  }, [entries, actionFilter, activeFilter, onFilterChange]);

  /** The action picked, which an export narrows to as the list does. */
  const pickedAction = actions.find((action) => action === actionFilter);

  const actionLabel = (action: AuditAction): string => t(`reports.auditActions.${action}`);

  const actionOptions = [
    { value: '', label: t('reports.allActions') },
    ...actions.map((a) => ({ value: a, label: actionLabel(a) })),
  ];

  const moduleOptions = [
    { value: '', label: t('reports.allModules') },
    ...offered.modules.map((m) => ({ value: m, label: moduleName(t, m) })),
  ];

  const orgOptions = [
    { value: '', label: t('reports.allOrgs') },
    ...offered.orgs.map(({ orgId, orgAlias = orgId }) => ({
      value: orgId,
      // Two orgs one alias named in turn, a scratch org made again: told apart by their ids.
      label:
        offered.orgs.filter((other) => (other.orgAlias ?? other.orgId) === orgAlias).length > 1 &&
        orgAlias !== orgId
          ? `${orgAlias} (${orgId})`
          : orgAlias,
    })),
  ];

  /**
   * "3 created · 1 failed", naming only the columns the run filled — after
   * "skipped" when the run skipped the object whole, told apart from an
   * object it did nothing to when no column says a count: nothing in any
   * column, a skipped object whose records the run never counted was not
   * listed, and a run that lost it read as one that never met it.
   */
  const countsLine = (counts: AuditObjectCounts): string =>
    [
      ...(counts.skipped === 'uncounted'
        ? [t('reports.counts.skippedUncounted')]
        : counts.skipped === 'counted'
          ? [t('reports.counts.skipped')]
          : []),
      ...COUNT_COLUMNS.filter((column) => (counts[column] ?? 0) > 0).map((column) =>
        t(`reports.counts.${column}`, { count: counts[column] ?? 0 }),
      ),
    ].join(' · ');

  /**
   * How a run was set up and let through, a phrase each: anonymized or not,
   * what became of emails and phones, Review skipped, a simulation or a
   * rehearsal before it, what fires on insert and on update, what the user
   * confirmed and decided. Counts and kinds, as the entry keeps them.
   */
  const contextLine = (context: AuditRunContext): string[] => {
    const fired = context.firedOnInsert;
    const firing = fired
      ? FIRED_KINDS.filter((kind) => fired[kind] > 0).map((kind) =>
          t(`reports.context.fired.${kind}`, { count: fired[kind] }),
        )
      : [];
    const onUpdate = context.firedOnUpdate;
    const firingOnUpdate = onUpdate
      ? FIRED_KINDS.filter((kind) => onUpdate[kind] > 0).map((kind) =>
          t(`reports.context.fired.${kind}`, { count: onUpdate[kind] }),
        )
      : [];
    return [
      t(
        context.anonymized
          ? context.anonymizationMode === 'everything'
            ? 'reports.context.anonymizedEverything'
            : 'reports.context.anonymized'
          : 'reports.context.notAnonymized',
      ),
      t(`reports.context.contactPoints.${context.contactPoints}`),
      ...(context.reviewSkipped ? [t('reports.context.reviewSkipped')] : []),
      ...(context.simulatedMinutesBefore !== undefined
        ? [t('reports.context.simulatedBefore', { minutes: context.simulatedMinutesBefore })]
        : []),
      ...(context.rehearsedMinutesBefore !== undefined
        ? [t('reports.context.rehearsedBefore', { minutes: context.rehearsedMinutesBefore })]
        : []),
      ...(fired
        ? [
            firing.length > 0
              ? t('reports.context.firedOnInsert', { list: firing.join(', ') })
              : t('reports.context.nothingFired'),
            ...(fired.unread.length > 0 ? [t('reports.context.automationUnread')] : []),
          ]
        : []),
      // Said only of what fires: a run that updates nothing, or whose updates
      // fire nothing, has nothing more to say than what fires on insert.
      ...(firingOnUpdate.length > 0
        ? [t('reports.context.firedOnUpdate', { list: firingOnUpdate.join(', ') })]
        : []),
      ...(context.confirmed?.length
        ? [
            t('reports.context.confirmed', {
              list: context.confirmed
                .map((question) => t(`reports.context.confirmation.${question}`))
                .join(', '),
            }),
          ]
        : []),
      ...(context.decisions?.length
        ? [
            t('reports.context.decisions', {
              list: context.decisions
                .map((decision) =>
                  [
                    t('reports.context.decisionCount', {
                      label: t(`reports.context.decision.${decision.kind}`),
                      count: decision.count,
                    }),
                    ...(decision.rows !== undefined
                      ? [t('reports.context.decisionRows', { count: decision.rows })]
                      : []),
                  ].join(' '),
                )
                .join(', '),
            }),
          ]
        : []),
    ];
  };

  /**
   * What the target's automation did after a command-line run, as its entry
   * keeps it: what it made tied to the run's records, per object, and the
   * Apex jobs the run's user queued, per type, with those that failed; or
   * that it was not observed. Counts only. An entry a hand wrote, whose
   * lists are no lists, says what it can.
   */
  const reactionLine = (reaction: AuditOrgReaction): string => {
    if (reaction.notObserved !== undefined) return t('reports.orgReaction.notObserved');
    const made = Array.isArray(reaction.made) ? reaction.made : [];
    const ofCalls = Array.isArray(reaction.ofCalls) ? reaction.ofCalls : [];
    const jobs = Array.isArray(reaction.jobs) ? reaction.jobs : [];
    const types = [...new Set(jobs.map((job) => job.jobType))];
    const ofType = (type: string, failedOnly: boolean): number =>
      jobs
        .filter((job) => job.jobType === type && (!failedOnly || job.status === 'Failed'))
        .reduce((sum, job) => sum + job.count, 0);
    const perObject = (counts: AuditOrgReaction['made']): string =>
      counts
        .map((object) => `${withColon(object.objectApiName)} ${formatNumber(object.count)}`)
        .join(', ');
    return [
      made.length > 0
        ? t('reports.orgReaction.made', { list: perObject(made) })
        : t('reports.orgReaction.madeNothing'),
      ...(ofCalls.length > 0
        ? [t('reports.orgReaction.ofCalls', { list: perObject(ofCalls) })]
        : []),
      ...(types.length > 0
        ? [
            t('reports.orgReaction.jobs', {
              list: types
                .map((type) => {
                  const failed = ofType(type, true);
                  return (
                    `${withColon(type)} ${formatNumber(ofType(type, false))}` +
                    (failed > 0 ? ` (${t('reports.orgReaction.failed', { count: failed })})` : '')
                  );
                })
                .join(', '),
            }),
          ]
        : []),
      ...(reaction.cut === true ? [t('reports.orgReaction.cut')] : []),
    ].join(' · ');
  };

  const shown = entries?.length ?? 0;
  const hasMore = total !== undefined && total > shown && onShowMore !== undefined;

  return (
    <div data-testid="audit-trail-viewer" className={className}>
      <div className="flex flex-col gap-3">
        {/* Filters */}
        <div className="flex flex-wrap gap-2" data-testid="audit-filters">
          <Select
            data-testid="action-filter"
            options={actionOptions}
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            placeholder={t('reports.filterByAction')}
          />
          <Select
            data-testid="module-filter"
            options={moduleOptions}
            value={activeFilter.module ?? ''}
            onChange={(e) => changeFilter({ ...activeFilter, module: e.target.value || undefined })}
            placeholder={t('reports.filterByModule')}
          />
          <Select
            data-testid="org-filter"
            options={orgOptions}
            value={activeFilter.orgId ?? ''}
            onChange={(e) => changeFilter({ ...activeFilter, orgId: e.target.value || undefined })}
            placeholder={t('reports.filterByOrg')}
          />
          {onExport && (
            <div className="ml-auto flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={exporting}
                focusableWhenDisabled
                onClick={() => onExport('csv', pickedAction)}
                data-testid="audit-export-csv"
              >
                {t('reports.exportCsv')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={exporting}
                focusableWhenDisabled
                onClick={() => onExport('json', pickedAction)}
                data-testid="audit-export-json"
              >
                {t('reports.exportJson')}
              </Button>
            </div>
          )}
        </div>

        {/* Entries */}
        {filteredEntries.length === 0 ? (
          <EmptyState title={t('reports.noAuditEntries')} />
        ) : (
          <div className="flex flex-col gap-1">
            {filteredEntries.map((entry) => {
              const objects = (entry.objects ?? []).filter((o) => countsLine(o) !== '');
              const setUp = [
                ...(entry.context ? contextLine(entry.context) : []),
                ...(entry.userId ? [t('reports.context.user', { user: entry.userId })] : []),
              ];
              const target = entry.orgAlias ?? entry.orgId;
              const source = entry.sourceOrgAlias ?? entry.sourceOrgId;
              // The lineage graph is saved under the run's operation id, in
              // the same call that writes its entry; an entry whose run has no
              // graph kept (none traced, or one the store has let go) offers
              // no link that would open another run's.
              const operationId = entry.operationId;
              const runLink =
                onOpenRun && operationId !== undefined && runsWithLineage?.has(operationId)
                  ? operationId
                  : undefined;
              // Named once: beside "Forge clone" the module said Forge a
              // second time, while "Cleanup delete", which five modules
              // record, needs it to say whose removal it was.
              const action = actionLabel(entry.action);
              const module = moduleName(t, entry.module);
              const said = auditDetailLines(t, entry.details);
              return (
                <div key={entry.id} data-testid={`audit-${entry.id}`}>
                  <Card>
                    <CardBody>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={getActionVariant(entry.action)}>{action}</Badge>
                          {!namesModule(action, module) && (
                            <span
                              data-testid={`audit-module-${entry.id}`}
                              className="text-xs text-[var(--sf-text-primary)]"
                            >
                              {module}
                            </span>
                          )}
                          {target && (
                            <span className="text-xs text-[var(--sf-text-primary)]">
                              {t('reports.intoOrg', { org: target })}
                            </span>
                          )}
                          {/* Where the run was started: the panel, a command
                              line, an MCP tool or a pipeline step, whose
                              entries this machine's trail on disk keeps. */}
                          {entry.surface && (
                            <span
                              data-testid={`audit-surface-${entry.id}`}
                              className="text-xs text-[var(--sf-text-primary)]"
                            >
                              {t(`reports.surface.${entry.surface}`)}
                            </span>
                          )}
                          {entry.outcome && (
                            <Badge variant={OUTCOME_VARIANTS[entry.outcome]}>
                              {t(`reports.outcome.${entry.outcome}`)}
                            </Badge>
                          )}
                          {entry.guard && (
                            <Badge variant={GUARD_VARIANTS[entry.guard]}>
                              {t(`reports.guard.${entry.guard}`)}
                            </Badge>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {runLink !== undefined && onOpenRun && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onOpenRun(runLink)}
                              data-testid={`audit-view-run-${entry.id}`}
                            >
                              {t('reports.viewRun')}
                            </Button>
                          )}
                          <span className="text-[10px] text-[var(--sf-text-secondary)]">
                            {localInstant(entry.timestamp, 'medium')}
                          </span>
                        </div>
                      </div>
                      {source && source !== target && (
                        <div className="mt-1 text-[10px] text-[var(--sf-text-secondary)]">
                          {t('reports.fromOrg', { org: source })}
                        </div>
                      )}
                      {/* Filed under an alias alone, by an earlier version:
                          a scratch org made again bears the name of the one
                          before it, which the run may have written to. */}
                      {entry.likelyOrgId && (
                        <div
                          data-testid={`audit-org-deduced-${entry.id}`}
                          className="mt-1 text-[10px] text-[var(--sf-text-secondary)]"
                        >
                          {t('reports.orgDeduced', { org: entry.likelyOrgId })}
                        </div>
                      )}
                      {/* A removal of what an earlier one left counts those
                          records alone: said, it does not read as the run's
                          whole removal. */}
                      {entry.leftBy && (
                        <div
                          data-testid={`audit-left-by-${entry.id}`}
                          className="mt-1 text-[10px] text-[var(--sf-text-secondary)]"
                        >
                          {t('reports.leftBy', {
                            date: localInstant(entry.leftBy, 'medium'),
                          })}
                        </div>
                      )}
                      {objects.length > 0 && (
                        <ul className="mt-1 text-[10px] text-[var(--sf-text-secondary)]">
                          {objects.map((o) => (
                            <li key={o.objectApiName}>
                              <span className="text-[var(--sf-text-primary)]">
                                {o.objectApiName}
                              </span>{' '}
                              {countsLine(o)}
                            </li>
                          ))}
                        </ul>
                      )}
                      {setUp.length > 0 && (
                        <div
                          data-testid={`audit-context-${entry.id}`}
                          className="mt-1 text-[10px] text-[var(--sf-text-secondary)]"
                        >
                          {setUp.join(' · ')}
                        </div>
                      )}
                      {/* What the target did after the run, under what was
                          predicted of it: a command line's, an MCP tool's or
                          an environment's run keeps it. */}
                      {entry.orgReaction && (
                        <div
                          data-testid={`audit-org-reaction-${entry.id}`}
                          className="mt-1 text-[10px] text-[var(--sf-text-secondary)]"
                        >
                          {reactionLine(entry.orgReaction)}
                        </div>
                      )}
                      {said.length > 0 && (
                        <div className="mt-1 text-[10px] text-[var(--sf-text-secondary)]">
                          {said.map(({ key, text }) => (
                            <span key={key} className="mr-2">
                              {text}
                            </span>
                          ))}
                        </div>
                      )}
                    </CardBody>
                  </Card>
                </div>
              );
            })}
          </div>
        )}

        {total !== undefined && total > 0 && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--sf-text-secondary)]">
              {t('reports.auditShowing', { shown, total })}
            </span>
            {hasMore && (
              <Button
                variant="secondary"
                size="sm"
                onClick={onShowMore}
                data-testid="audit-show-more"
              >
                {t('reports.showMore')}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
