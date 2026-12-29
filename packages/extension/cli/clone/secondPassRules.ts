/**
 * The target's validation rules a clone's dry run judges the updates of its
 * second pass by, less those the run's mute lifts.
 */
import { gapLiftedBy, type MutedAutomationAlsoLifted } from '@sandforge/shared';
import type { ForgeExecutorDeps } from '../../src/modules/forge/ForgeExecutor.js';
import type { TargetGapReader } from '../../src/modules/forge/TargetGapReader.js';

/**
 * @param reader - What read the target's gaps, whose rules it kept.
 * @param lifted - The rules the mute lifts, asked at each read: planned again
 *   once the rows are read, a mute lifts others.
 */
export function secondPassRulesOf(
  reader: Pick<TargetGapReader, 'secondPassRules'>,
  lifted: () => readonly MutedAutomationAlsoLifted[] | undefined,
): NonNullable<ForgeExecutorDeps['secondPassRules']> {
  return async (targetOrgId, objectApiName) => {
    const read = await reader.secondPassRules(targetOrgId, objectApiName);
    return {
      ...read,
      rules: read.rules.filter(
        ({ name }) =>
          !gapLiftedBy(
            { kind: 'validation_rule', objectApiName, detail: { rule: name } },
            lifted(),
          ),
      ),
    };
  };
}
