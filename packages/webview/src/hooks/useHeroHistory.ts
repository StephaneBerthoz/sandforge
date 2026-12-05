import { useCallback, useMemo } from 'react';
import type {
  CheckpointListResponse,
  OperationCompleted,
  OperationFailed,
  ReportsAuditResponse,
  SalesforceOrg,
} from '@sandforge/shared';
import type { HeroHistory } from '../navigation/heroFor';
import { usableCheckpoints } from '../pages/Checkpoint/checkpointFacts';
import { recordedRunOf } from '../utils/auditRuns';
import { canFill } from '../utils/orgToFill';
import { useBridgeQuery } from './useBridgeQuery';
import { useMessageListener } from './useMessageBus';

/**
 * What the org selected has received, for the hero of Home and of the tour:
 * the last run that wrote to it, from this machine's audit trail, and its
 * latest checkpoint a rewind reaches, read from this machine as the
 * Checkpoints tile reads it. The launcher is told the same two by the
 * extension (`sidebar:lastRun`, `sidebar:lastCheckpoint`).
 *
 * Asked only of an org a fill is offered to — connected, and a sandbox, a
 * scratch org or a Developer Edition —: the hero reads no other's. Undefined
 * until both answers are in, and when either could not be read: the hero
 * then offers the fill, as it did before it knew any of this. Read again as a
 * run ends, the fill among them.
 *
 * @param org - The org selected, if any.
 */
export function useHeroHistory(org: SalesforceOrg | undefined): HeroHistory | undefined {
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
    if (orgId === undefined || runs.error !== null || checkpoints.error !== null) return undefined;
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
  }, [orgId, runs.data, runs.error, checkpoints.data, checkpoints.error]);
}
