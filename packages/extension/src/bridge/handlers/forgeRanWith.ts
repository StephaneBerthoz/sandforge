/**
 * What a Forge run ran with, beside what it came to: its config, free of its
 * two orgs, and the orgs it read from and wrote to.
 *
 * The answer a run ends with carries it, as its entry in the history does.
 * The answer went out without it: the results of a run that anonymized read a
 * config that was not there, offered no verification of the values, and the
 * report copied from them said "Anonymized: no".
 */
import type { ForgeConfig, ForgeExecutionResult, ForgeRunChoices } from '@sandforge/shared';

/** What says how a run ran, which its config does not hold. */
export type ForgeRanBeside = Pick<
  ForgeExecutionResult,
  'choices' | 'sourceOrganizationId' | 'targetOrganizationId'
>;

/** What {@link forgeRanWith} says of a run. */
export type ForgeRanWith = Required<
  Pick<ForgeExecutionResult, 'config' | 'targetOrgId' | 'sourceOrgId'>
> &
  ForgeRanBeside;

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

/** The choices a run was sent, those it was not asked left out. */
function choicesMade({ anonymizationRules, files, muteAutomation }: ForgeRunChoices) {
  return {
    ...(anonymizationRules ? { anonymizationRules } : {}),
    ...(files ? { files } : {}),
    ...(muteAutomation === true ? { muteAutomation } : {}),
  } satisfies ForgeRunChoices;
}

/**
 * The config a run ran with and its two orgs, to spread over its result.
 *
 * @param config The config as the page sent it.
 * @param beside What the page sent with it, and the Organization Ids the two
 *   orgs answered with. Without the choices the history could not run its
 *   failures again as it ran: they went with the page's own, no file, no
 *   mute, other methods.
 */
export function forgeRanWith(config: ForgeConfig, beside: ForgeRanBeside = {}): ForgeRanWith {
  const { choices, sourceOrganizationId, targetOrganizationId } = beside;
  return {
    config: stripOrgIds(config),
    targetOrgId: config.targetOrgId,
    sourceOrgId: config.sourceOrgId,
    ...(choices ? { choices: choicesMade(choices) } : {}),
    ...(sourceOrganizationId ? { sourceOrganizationId } : {}),
    ...(targetOrganizationId ? { targetOrganizationId } : {}),
  };
}
