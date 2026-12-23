import type { SyncConflictStrategy, SyncDeltaOutcome } from '../types/sync.types.js';

/**
 * Whether records an object's read found in conflict may differ for the way
 * they are anonymized alone, and stay as the target holds them: its
 * anonymization changed since the object's watermark, whether or not that is
 * the first reason it was read whole for, under a strategy that can keep the
 * target's value over one the source holds. Merge keeps it only where the
 * source has none, and source wins never does.
 */
export function mayKeepEarlierAnonymization(
  delta: Pick<SyncDeltaOutcome, 'reason' | 'otherReasons'> | undefined,
  strategy: SyncConflictStrategy,
): boolean {
  if (strategy !== 'target_wins' && strategy !== 'newest_wins') return false;
  return [delta?.reason, ...(delta?.otherReasons ?? [])].some(
    (reason) => reason === 'anonymization_changed' || reason === 'anonymization_rule_changed',
  );
}
