/**
 * What `sandforge sync` prints of the records the target held with other
 * values: what a run settled of them, and what a dry run would. Counts and
 * field names alone, never a value.
 */

import {
  mayKeepEarlierAnonymization,
  type SyncConflictStrategy,
  type SyncObjectResult,
  type SyncObjectSimulation,
} from '@sandforge/shared';

/** What each strategy does, as the lines say it. */
const DECIDED: Readonly<Record<SyncConflictStrategy, string>> = {
  source_wins: "the source's values written",
  target_wins: "the target's values kept",
  newest_wins: 'whichever was changed last kept',
  merge: "the source's values written, the target's kept where the source has none",
};

/**
 * The warning on an object read whole because its anonymization changed, among
 * other reasons maybe: a value the target keeps may be in clear, written so by
 * an earlier run or brought by a refresh of the target since.
 */
const AFTER_ANONYMIZATION =
  'read whole because the way it is anonymized changed: some of these records may differ for ' +
  'that alone, and a value the target keeps then stays as it was, personal data perhaps ' +
  'included. To replace it, run the configuration once in full (Run full next ' +
  "time, Saved tab) with its conflicts settled on the source's values";

/** The lines of an object a run wrote; none when no record held other values. */
export function conflictsSettledLines(
  result: Pick<SyncObjectResult, 'conflictsSettled' | 'delta'>,
): string[] {
  const settled = result.conflictsSettled;
  if (!settled) return [];
  return [
    `${settled.records} record(s) written held other values in the target on ` +
      `${settled.fields.join(', ')}: ${DECIDED[settled.strategy]} (${settled.strategy}); ` +
      `${settled.kept} left with a value of the target's`,
    ...(settled.kept > 0 && mayKeepEarlierAnonymization(result.delta, settled.strategy)
      ? [AFTER_ANONYMIZATION]
      : []),
  ];
}

/** The lines of an object a dry run found in conflict; none when it found none. */
export function simulatedConflictLines(
  simulated: Pick<SyncObjectSimulation, 'conflicts' | 'conflictFields' | 'delta'>,
  strategy: SyncConflictStrategy,
): string[] {
  if (simulated.conflictFields.length === 0) return [];
  return [
    `differ on: ${simulated.conflictFields.join(', ')}`,
    ...(mayKeepEarlierAnonymization(simulated.delta, strategy) ? [AFTER_ANONYMIZATION] : []),
  ];
}
