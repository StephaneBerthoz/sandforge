/**
 * What a Forge run ran with, beside what it came to: its config, free of its
 * two orgs, and the orgs it read from and wrote to.
 *
 * The answer a run ends with carries it, as its entry in the history does.
 * The answer went out without it: the results of a run that anonymized read a
 * config that was not there, offered no verification of the values, and the
 * report copied from them said "Anonymized: no".
 */
import type { ForgeConfig, ForgeExecutionResult } from '@sandforge/shared';

/** What {@link forgeRanWith} says of a run. */
export type ForgeRanWith = Required<
  Pick<ForgeExecutionResult, 'config' | 'targetOrgId' | 'sourceOrgId'>
>;

/**
 * Drop the org pair from a config so it can be stored as a replay recipe.
 *
 * Copy-then-delete rather than rest destructuring: the repo's
 * `no-unused-vars` rule flags the two discarded bindings. Spreading keeps
 * every other field, including ones added to ForgeConfig later — an explicit
 * field list would silently stop persisting them.
 */
function stripOrgIds(config: ForgeConfig): Omit<ForgeConfig, 'sourceOrgId' | 'targetOrgId'> {
  const copy: Partial<ForgeConfig> = { ...config };
  delete copy.sourceOrgId;
  delete copy.targetOrgId;
  return copy as Omit<ForgeConfig, 'sourceOrgId' | 'targetOrgId'>;
}

/**
 * The config a run ran with and its two orgs, to spread over its result.
 *
 * @param config The config as the page sent it.
 */
export function forgeRanWith(config: ForgeConfig): ForgeRanWith {
  return {
    config: stripOrgIds(config),
    targetOrgId: config.targetOrgId,
    sourceOrgId: config.sourceOrgId,
  };
}
