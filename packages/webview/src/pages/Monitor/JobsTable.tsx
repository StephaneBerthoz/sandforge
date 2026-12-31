import React, { useState, useMemo, useCallback } from 'react';
import { useFileSave } from '../../hooks/useFileSave';
import { useTranslation } from 'react-i18next';
import { localDay } from '@sandforge/shared';
import { ChevronDown, ChevronUp, Download } from 'lucide-react';
import { cn } from '../../theme';
import { Card, CardBody } from '../../components/ui/Card';
import { Icon } from '../../components/ui/Icon';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import type { JobDisplayInfo } from './MonitorPage';
import { orgStatusWord } from './monitorUtils';
import {
  dateTimeFormat,
  formatNumber,
  formatRelativeTimeI18n,
  formatStoredDate,
  formatPercent,
} from '../../utils/formatters';

/** Filter for job status */
export type JobFilter = 'all' | 'running' | 'failed' | 'completed';

/** Beyond this age a job's time is shown as a date rather than as elapsed hours. */
const DAY_MS = 24 * 3_600_000;

/** Order of the job rows inside a class group, by creation date. */
type JobOrder = 'newest' | 'oldest';

/** Props for JobsTable component */
export interface JobsTableProps {
  jobs: JobDisplayInfo[];
  className?: string;
  /** True while the jobs query has not answered yet: placeholders, not "no jobs". */
  isLoading?: boolean;
}

/** Group of jobs by Apex class */
interface JobGroup {
  className: string;
  jobs: JobDisplayInfo[];
  totalRuns: number;
  successRate: number;
  avgDuration: string;
  failedCount: number;
}

/** Badge variant for job status */
function statusVariant(status: string): BadgeVariant {
  const map: Record<string, BadgeVariant> = {
    Queued: 'info',
    Processing: 'warning',
    Completed: 'success',
    Failed: 'error',
    Aborted: 'error',
  };
  return map[status] ?? 'default';
}

/** Group jobs by their jobType/class, ordering each group's rows by `order` */
function groupJobs(jobs: JobDisplayInfo[], order: JobOrder): JobGroup[] {
  const groups = new Map<string, JobDisplayInfo[]>();
  for (const job of jobs) {
    const key = job.jobType || 'Other';
    const group = groups.get(key) ?? [];
    group.push(job);
    groups.set(key, group);
  }

  const built = Array.from(groups.entries()).map(([className, classJobs]) => {
    const completed = classJobs.filter((j) => j.status === 'Completed');
    const failed = classJobs.filter((j) => j.status === 'Failed');
    const successRate =
      classJobs.length > 0 ? Math.round((completed.length / classJobs.length) * 100) : 0;

    return {
      className,
      jobs: classJobs.sort((a, b) => {
        const delta = new Date(b.createdDate).getTime() - new Date(a.createdDate).getTime();
        return order === 'newest' ? delta : -delta;
      }),
      totalRuns: classJobs.length,
      successRate,
      avgDuration: '-',
      failedCount: failed.length,
    };
  });

  /* Groups carrying failures come first: the accordion is collapsed by default,
     so whatever lands on top is what gets opened. Map insertion order used to
     bury a class with 5 failures under the healthy ones. */
  return built.sort(
    (a, b) =>
      b.failedCount - a.failedCount ||
      b.totalRuns - a.totalRuns ||
      a.className.localeCompare(b.className),
  );
}

/** Filter jobs by status */
function filterJobs(jobs: JobDisplayInfo[], filter: JobFilter): JobDisplayInfo[] {
  switch (filter) {
    case 'running':
      return jobs.filter((j) => j.status === 'Processing' || j.status === 'Queued');
    case 'failed':
      return jobs.filter((j) => j.status === 'Failed');
    case 'completed':
      return jobs.filter((j) => j.status === 'Completed');
    default:
      return jobs;
  }
}

/**
 * Enhanced jobs table with grouping by Apex class, filtering, and status indicators.
 * Groups jobs into accordion-like expandable sections.
 *
 * Virtualization note (audit cycle 2): intentionally NOT virtualized. The
 * accordion keeps groups collapsed by default, so only expanded groups' rows
 * enter the DOM, and the monitor payload is bounded (recent jobs per poll).
 * VirtualList would require fixed-height scroll containers per group (visual
 * change) and make `job-row-*` assertions depend on jsdom overscan behavior.
 * Memoized instead: props are flat and `jobs` identity is stable between
 * polls, so the 10s tick that moves the data's age on in useMonitorPageData
 * no longer re-renders the accordion.
 */
/** Export jobs to CSV and trigger download via data URI. */
/**
 * The CSV for `jobs`.
 *
 * It used to save the file itself, from module scope, with a detached anchor —
 * which a sandboxed webview frequently could not honour. Building the text and
 * letting the caller hand it to the host keeps this a pure function and puts
 * the save where the outcome can be reported.
 */
function buildJobsCsv(jobs: JobDisplayInfo[]): string {
  const headers = [
    'ID',
    'Status',
    'Type',
    'Object',
    'Total Records',
    'Processed',
    'Failed',
    'Created By',
    'Created Date',
  ];
  const rows = jobs.map((j) => [
    j.id,
    j.status,
    j.jobType ?? '',
    j.objectType ?? '',
    String(j.totalRecords ?? ''),
    String(j.processedRecords ?? ''),
    String(j.failedRecords ?? ''),
    j.createdBy ?? '',
    j.createdDate,
  ]);
  const csv = [headers, ...rows]
    .map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(','))
    .join('\n');
  return csv;
}

export const JobsTable: React.FC<JobsTableProps> = React.memo(({ jobs, className, isLoading }) => {
  const { save } = useFileSave();
  const { t } = useTranslation();
  const [filter, setFilter] = useState<JobFilter>('all');
  const [order, setOrder] = useState<JobOrder>('newest');
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const filteredJobs = useMemo(() => filterJobs(jobs, filter), [jobs, filter]);
  const groups = useMemo(() => groupJobs(filteredJobs, order), [filteredJobs, order]);

  /** How many jobs each filter keeps — shown on the buttons so a failure is
      visible without clicking, and so an empty list is explained rather than
      read as "this org has no jobs". */
  const filterCounts = useMemo<Record<JobFilter, number>>(
    () => ({
      all: jobs.length,
      running: filterJobs(jobs, 'running').length,
      failed: filterJobs(jobs, 'failed').length,
      completed: filterJobs(jobs, 'completed').length,
    }),
    [jobs],
  );

  const activeCount = jobs.filter((j) => j.status === 'Processing' || j.status === 'Queued').length;

  const handleExportCsv = useCallback(() => {
    const date = localDay();
    save(`sandforge-jobs-${date}.csv`, buildJobsCsv(filteredJobs), ['csv']);
  }, [filteredJobs, save]);

  const toggleOrder = (): void => {
    setOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'));
  };

  const toggleGroup = (className: string): void => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(className)) {
        next.delete(className);
      } else {
        next.add(className);
      }
      return next;
    });
  };

  const FILTERS: Array<{ key: JobFilter; label: string }> = [
    { key: 'all', label: t('monitor.filterAll', 'All') },
    { key: 'running', label: t('monitor.filterRunning', 'Running') },
    { key: 'failed', label: t('monitor.filterFailed', 'Failed') },
    { key: 'completed', label: t('monitor.filterCompleted', 'Completed') },
  ];

  return (
    <Card className={cn('border-0 bg-transparent shadow-none', className)}>
      {/* No title of its own: the card it sits in is titled Recent Apex Jobs,
          and this one said it a second time under "Jobs". */}
      <div className="flex items-center justify-between gap-2 px-4 pb-2">
        <p className="text-xs text-text-secondary">
          {t('monitor.activeJobs', { count: activeCount })}
        </p>
        {jobs.length > 0 && (
          <button
            type="button"
            onClick={handleExportCsv}
            className={cn(
              'flex items-center gap-1 px-2 py-1 rounded-sm text-xs',
              'text-text-secondary hover:text-text-primary hover:bg-surface-1',
              'transition-colors',
            )}
            data-testid="export-csv-btn"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            {t('monitor.exportCsv')}
          </button>
        )}
      </div>
      <CardBody>
        {/* Filter buttons */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 'var(--sf-space-1)',
            marginBottom: 'var(--sf-space-3)',
          }}
          data-testid="job-filters"
        >
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              data-testid={`filter-${f.key}`}
              onClick={() => setFilter(f.key)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '2px 8px',
                fontSize: 'var(--sf-font-size-xs)',
                borderRadius: 'var(--sf-radius-sm)',
                border: '1px solid var(--sf-border)',
                backgroundColor: filter === f.key ? 'var(--sf-button-bg)' : 'transparent',
                color: filter === f.key ? 'var(--sf-button-fg)' : 'var(--sf-text-secondary)',
                cursor: 'pointer',
              }}
            >
              <span>{f.label}</span>
              <span
                data-testid={`filter-count-${f.key}`}
                style={{
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {formatNumber(filterCounts[f.key])}
              </span>
            </button>
          ))}
        </div>

        {/* Grouped jobs */}
        {jobs.length === 0 && isLoading ? (
          /* An empty list and a list not read yet look the same; saying "no
             recent jobs" before the org has answered is a claim, not a fact. */
          <div
            data-testid="jobs-loading"
            aria-busy="true"
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sf-space-2)' }}
          >
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                aria-hidden="true"
                style={{
                  height: '32px',
                  borderRadius: 'var(--sf-radius-md)',
                  border: '1px solid var(--sf-border)',
                  backgroundColor: 'var(--sf-bg-input)',
                  opacity: 0.6,
                }}
              />
            ))}
          </div>
        ) : groups.length === 0 ? (
          <p
            style={{
              fontSize: 'var(--sf-font-size-xs)',
              color: 'var(--sf-text-secondary)',
              textAlign: 'center',
              padding: 'var(--sf-space-4) 0',
            }}
          >
            {t('monitor.noJobs', 'No recent jobs')}
          </p>
        ) : (
          <div
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sf-space-2)' }}
            data-testid="job-groups"
          >
            {groups.map((group) => {
              const isExpanded = expandedGroups.has(group.className);
              return (
                <div
                  key={group.className}
                  style={{
                    borderRadius: 'var(--sf-radius-md)',
                    border: '1px solid var(--sf-border)',
                    overflow: 'hidden',
                  }}
                  data-testid={`job-group-${group.className}`}
                >
                  {/* Group header */}
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.className)}
                    data-testid={`group-toggle-${group.className}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--sf-space-2)',
                      width: '100%',
                      padding: 'var(--sf-space-2) var(--sf-space-3)',
                      backgroundColor: 'var(--sf-bg-secondary)',
                      border: 'none',
                      cursor: 'pointer',
                      color: 'var(--sf-text-primary)',
                      fontSize: 'var(--sf-font-size-sm)',
                    }}
                  >
                    {/* Drawn by <Icon>: the codicon font these spans counted
                        on never reaches a webview, and the group's arrow
                        was an empty box. */}
                    <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} />
                    <span style={{ color: 'var(--sf-accent)' }}>
                      <Icon name="symbol-method" />
                    </span>
                    <span style={{ fontWeight: 600, flex: 1, textAlign: 'left' }}>
                      {group.className}
                    </span>
                    <span
                      style={{
                        fontSize: 'var(--sf-font-size-xs)',
                        color: 'var(--sf-text-secondary)',
                      }}
                    >
                      {t('monitor.runCount', { count: group.totalRuns })}
                    </span>
                    <span
                      style={{
                        fontSize: 'var(--sf-font-size-xs)',
                        color: 'var(--sf-text-secondary)',
                      }}
                    >
                      {t('monitor.groupSuccessRate', { percent: formatPercent(group.successRate) })}
                    </span>
                    {group.failedCount > 0 && (
                      <Badge variant="error">
                        {t('monitor.failedCount', { count: group.failedCount })}
                      </Badge>
                    )}
                  </button>

                  {/* Expanded job rows */}
                  {isExpanded && (
                    /* The rows are laid out with flex rather than a <table>, so the
                       table roles are what carries the column header and its sort
                       state to a screen reader. */
                    <div
                      data-testid={`group-jobs-${group.className}`}
                      role="table"
                      aria-label={group.className}
                    >
                      <div
                        role="row"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 'var(--sf-space-3)',
                          padding: 'var(--sf-space-1) var(--sf-space-4)',
                          borderTop: '1px solid var(--sf-border)',
                          fontSize: 'var(--sf-font-size-xs)',
                        }}
                      >
                        {/* One header per cell, or a screen reader counts a
                            one-column header over five-column rows and hangs the
                            sort state on the status column. Only the sortable one
                            is drawn: the others name columns the content already
                            makes plain to the eye. */}
                        <span role="columnheader" className="sr-only">
                          {t('common.status', 'Status')}
                        </span>
                        <span role="columnheader" className="sr-only">
                          {t('common.object', 'Object')}
                        </span>
                        <span role="columnheader" className="sr-only">
                          {t('common.records', 'Records')}
                        </span>
                        <span role="columnheader" className="sr-only">
                          {t('monitor.errorLogs.user', 'User')}
                        </span>
                        <div
                          role="columnheader"
                          data-testid={`jobs-created-header-${group.className}`}
                          aria-sort={order === 'newest' ? 'descending' : 'ascending'}
                          style={{ marginLeft: 'auto', minWidth: '120px', textAlign: 'right' }}
                        >
                          {/* The trigger is a real button: a click handler on the
                              header alone is unreachable by keyboard. */}
                          <button
                            type="button"
                            data-testid={`jobs-created-sort-${group.className}`}
                            onClick={toggleOrder}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '2px',
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              cursor: 'pointer',
                              color: 'var(--sf-text-secondary)',
                              font: 'inherit',
                            }}
                          >
                            {t('monitor.orgCreated', 'Created')}
                            {order === 'newest' ? (
                              <ChevronDown size={12} aria-hidden="true" />
                            ) : (
                              <ChevronUp size={12} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>
                      {group.jobs.map((job) => {
                        const created = new Date(job.createdDate);
                        // A creation date that is not a date threw "Invalid
                        // time value", and the jobs table did not render.
                        const exactCreated =
                          formatStoredDate(
                            job.createdDate,
                            dateTimeFormat({ dateStyle: 'short', timeStyle: 'short' }).format,
                          ) ?? t('common.dateUnknown');
                        const isRecent = Date.now() - created.getTime() < DAY_MS;
                        return (
                          <div
                            key={job.id}
                            role="row"
                            data-testid={`job-row-${job.id}`}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 'var(--sf-space-3)',
                              padding: 'var(--sf-space-2) var(--sf-space-4)',
                              borderTop: '1px solid var(--sf-border)',
                              backgroundColor:
                                job.status === 'Failed'
                                  ? 'color-mix(in srgb, var(--sf-error) 5%, transparent)'
                                  : 'transparent',
                              fontSize: 'var(--sf-font-size-xs)',
                            }}
                          >
                            <span role="cell">
                              <Badge variant={statusVariant(job.status)}>
                                {orgStatusWord(t, job.status)}
                              </Badge>
                            </span>
                            {/* A failed row is tinted, and description text falls
                              under AA on the tint: its cells take the editor foreground. */}
                            <span
                              role="cell"
                              style={{
                                color:
                                  job.status === 'Failed'
                                    ? 'var(--sf-text-primary)'
                                    : 'var(--sf-text-secondary)',
                                minWidth: '80px',
                              }}
                            >
                              {job.objectType ?? '-'}
                            </span>
                            <span
                              role="cell"
                              style={{
                                flex: 1,
                                color: 'var(--sf-text-primary)',
                                fontFamily: 'monospace',
                              }}
                            >
                              {job.totalRecords !== undefined
                                ? `${formatNumber(job.processedRecords ?? 0)} / ${formatNumber(job.totalRecords)}`
                                : '-'}
                              {(job.failedRecords ?? 0) > 0 && (
                                <span
                                  className="text-status-error"
                                  style={{
                                    marginLeft: 'var(--sf-space-1)',
                                  }}
                                >
                                  ({t('monitor.jobErrorCount', { count: job.failedRecords ?? 0 })})
                                </span>
                              )}
                            </span>
                            <span
                              role="cell"
                              style={{
                                color:
                                  job.status === 'Failed'
                                    ? 'var(--sf-text-primary)'
                                    : 'var(--sf-text-secondary)',
                              }}
                            >
                              {job.createdBy}
                            </span>
                            {/* How long ago answers "is this still moving?" at a
                              glance; the exact stamp stays one hover away. Past a
                              day the elapsed time only counts hours ("720h ago"),
                              and the job list has no time window, so an old job
                              shows its date instead. */}
                            <span
                              role="cell"
                              data-testid={`job-created-${job.id}`}
                              title={exactCreated}
                              style={{
                                color:
                                  job.status === 'Failed'
                                    ? 'var(--sf-text-primary)'
                                    : 'var(--sf-text-secondary)',
                                minWidth: '120px',
                                textAlign: 'right',
                              }}
                            >
                              {isRecent
                                ? formatRelativeTimeI18n(
                                    created.getTime(),
                                    t,
                                    'common.relativeTime',
                                  )
                                : exactCreated}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardBody>
    </Card>
  );
});

JobsTable.displayName = 'JobsTable';
