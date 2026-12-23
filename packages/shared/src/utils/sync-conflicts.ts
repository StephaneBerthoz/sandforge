import type { SyncConflictStrategy, SyncDeltaOutcome } from '../types/sync.types.js';

/**
 * Whether records an object's read found in conflict may differ for the way
 * they are anonymized alone, and stay as an earlier run wrote them: the
 * object was read whole because its anonymization changed, under a strategy
 * that can keep the target's value over one the source holds. Merge keeps it
 * only where the source has none, and source wins never does.
 */
export function mayKeepEarlierAnonymization(
  delta: Pick<SyncDeltaOutcome, 'reason'> | undefined,
  strategy: SyncConflictStrategy,
): boolean {
  if (strategy !== 'target_wins' && strategy !== 'newest_wins') return false;
  return (
    delta?.reason === 'anonymization_changed' || delta?.reason === 'anonymization_rule_changed'
  );
}
