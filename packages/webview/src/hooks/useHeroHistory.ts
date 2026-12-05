import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CheckpointListResponse,
  OperationCompleted,
  OperationFailed,
  ReportsAuditResponse,
  SalesforceOrg,
} from '@sandforge/shared';
import type { HeroHistory, HeroPending } from '../navigation/heroFor';
import { usableCheckpoints } from '../pages/Checkpoint/checkpointFacts';
import { recordedRunOf } from '../utils/auditRuns';
import { canFill } from '../utils/orgToFill';
import { useBridgeQuery } from './useBridgeQuery';
import { useMessageListener } from './useMessageBus';

/** Where a query stands for one org: asked, then answered. */
interface Seen {
  key: string | undefined;
  asked: boolean;
  answered: boolean;
}

/**
 * Whether a query has come back for `key` since `key` became the one asked
 * about: seen in flight for it, then no longer. A query keeps the answer it
 * had for the org before until its own comes back, and that answer is not
 * this org's. A query read again for the same org stays answered.
 */
function useAnsweredFor(key: string | undefined, loading: boolean): boolean {
  const [seen, setSeen] = useState<Seen>({ key, asked: false, answered: false });
  const current = useMemo(
    () => (seen.key === key ? seen : { key, asked: false, answered: false }),
    [seen, key],
  );
  // A new org starts over, in the render that names it.
  if (current !== seen) setSeen(current);
  useEffect(() => {
    if (loading && !current.asked) setSeen({ ...current, asked: true });
    else if (!loading && current.asked && !current.answered) {
      setSeen({ ...current, answered: true });
    }
  }, [loading, current]);
  return current.answered;
}

/**
 * What the org selected has received, for the hero of Home and of the tour:
 * the last run that wrote to it, from this machine's audit trail, and its
 * latest checkpoint a rewind reaches, read from this machine as the
 * Checkpoints tile reads it. The launcher is told the same two by the
 * extension (`sidebar:lastRun`, `sidebar:lastCheckpoint`).
 *
 * Asked only of an org a fill is offered to — connected, and a sandbox, a
 * scratch org or a Developer Edition —: the hero reads no other's. Pending
 * until both answers for that org are in: the hero said "Fill <alias> with
 * demo data", then gave way, at each opening. Undefined when not asked, and
 * once either could not be read: the hero then offers the fill, as it did
 * before it knew any of this, and as the launcher does. Read again as a run
 * ends, the fill among them, keeping what it had meanwhile.
 *
 * @param org - The org selected, if any.
 */
export function useHeroHistory(
  org: SalesforceOrg | undefined,
): HeroHistory | HeroPending | undefined {
  const orgId = org !== undefined && canFill(org) ? org.id : undefined;
  const runsAsked = useMemo(
    () => (orgId !== undefined ? { orgId, writesOnly: true, limit: 1 } : undefined),
    [orgId],
  );
  const checkpointsAsked = useMemo(() => (orgId !== undefined ? { orgId } : undefined), [orgId]);
  const runs = useBridgeQuery<ReportsAuditResponse['payload']>('reports:audit', runsAsked, {
    skip: orgId === undefined,
  });
  const checkpoints = useBridgeQuery<CheckpointListResponse['payload']>(
    'checkpoint:list',
    checkpointsAsked,
    { skip: orgId === undefined },
  );
  const runsAnswered = useAnsweredFor(orgId, runs.loading);
  const checkpointsAnswered = useAnsweredFor(orgId, checkpoints.loading);

  const { refetch: readRunsAgain } = runs;
  const { refetch: readCheckpointsAgain } = checkpoints;
  const readAgain = useCallback(() => {
    if (orgId === undefined) return;
    readRunsAgain();
    readCheckpointsAgain();
  }, [orgId, readRunsAgain, readCheckpointsAgain]);
  useMessageListener<OperationCompleted>('operation:completed', readAgain);
  useMessageListener<OperationFailed>('operation:failed', readAgain);

  return useMemo(() => {
    if (orgId === undefined) return undefined;
    if (!runsAnswered || !checkpointsAnswered) return { orgId, pending: true };
    if (runs.error !== null || checkpoints.error !== null) return undefined;
    const entries = runs.data?.entries;
    const listed = checkpoints.data?.checkpoints;
    if (!Array.isArray(entries) || !Array.isArray(listed)) return undefined;
    const [last] = entries;
    const [latest] = usableCheckpoints(listed);
    return {
      orgId,
      ...(last !== undefined ? { lastRun: recordedRunOf(last) } : {}),
      ...(latest !== undefined
        ? {
            checkpoint: {
              checkpointId: latest.checkpointId,
              name: latest.checkpoint.name,
              takenAt: latest.checkpoint.takenAt,
            },
          }
        : {}),
    };
  }, [
    orgId,
    runsAnswered,
    checkpointsAnswered,
    runs.data,
    runs.error,
    checkpoints.data,
    checkpoints.error,
  ]);
}
