import { useCallback, useMemo, useState } from 'react';
import type { OperationCompleted, OperationFailed, ReportsAuditResponse } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useMessageListener } from '../../hooks/useMessageBus';
import { recordedRunOf, type RecordedRun } from '../../utils/auditRuns';

/** What `reports:audit:response` carries. */
type AuditPayload = ReportsAuditResponse['payload'];

/** The runs the Recent operations tile lists. */
const RECENT_RUNS = 5;

/** The days the KPI counts over. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** What Home shows of the runs that wrote to an org. */
export interface OrgRuns {
  /** The newest runs, newest first; undefined while they are read, null when the read failed. */
  recent: RecordedRun[] | null | undefined;
  /** How many runs wrote over the last seven days; undefined while they are read, null when the read failed. */
  lastWeek: number | null | undefined;
}

/**
 * The runs that wrote to an org, as Reports lists them: this machine's audit
 * trail, the panel's runs and those of the command line, the MCP tools and
 * the pipelines, kept across a reload. Every org's when none is selected.
 *
 * The KPI and the tile read a store of the runs this panel had seen, ten at
 * most and gone at each reload: Home said "No recent operations" and 0 runs
 * over seven days of an org SandForge had just filled. Read again as a run
 * ends in this window; a run of the command line shows at the next visit.
 *
 * The runs that wrote alone: a verification, a rehearsal, a take of a
 * checkpoint or a run stopped before it wrote was counted and listed as one.
 */
export function useOrgRuns(orgId: string | null): OrgRuns {
  const [readAt, setReadAt] = useState(() => Date.now());
  const since = useMemo(() => new Date(readAt - WEEK_MS).toISOString(), [readAt]);
  const scope = orgId !== null ? { orgId, writesOnly: true } : { writesOnly: true };
  const recent = useBridgeQuery<AuditPayload>('reports:audit', { ...scope, limit: RECENT_RUNS });
  const week = useBridgeQuery<AuditPayload>('reports:audit', { ...scope, since, limit: 1 });

  const { refetch } = recent;
  const readAgain = useCallback(() => {
    setReadAt(Date.now());
    refetch();
  }, [refetch]);
  useMessageListener<OperationCompleted>('operation:completed', readAgain);
  useMessageListener<OperationFailed>('operation:failed', readAgain);

  const runs = useMemo(() => recent.data?.entries.map(recordedRunOf), [recent.data]);
  return {
    recent: recent.error ? null : runs,
    lastWeek: week.error ? null : week.data?.total,
  };
}
