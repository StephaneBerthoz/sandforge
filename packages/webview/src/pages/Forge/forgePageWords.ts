import {
  readForgeNodeError,
  type ForgeCycleLookup,
  type ForgeCycleResolution,
} from '@sandforge/shared';
import type { TFunction } from 'i18next';
import { listWords } from '../../utils/listWords';

/**
 * How the run gets through a cycle of the plan, from the lookups it names; the
 * plan's own words for one that names none, as a version before gave it.
 */
export function cycleWords(t: TFunction, cycle: ForgeCycleResolution): string {
  const { refused = [], filledIn = [], leftEmpty = [] } = cycle;
  const list = (items: readonly string[]): string =>
    listWords([...new Set(items)], (key) => t(key));
  const lookups = (of: readonly ForgeCycleLookup[]): string =>
    list(of.map((lookup) => t('forgeRun.review.cycle.lookup', { ...lookup })));
  const parents = (of: readonly ForgeCycleLookup[]): string =>
    list(of.map((lookup) => lookup.parent));
  if (refused.length > 0) {
    return t('forgeRun.review.cycle.unbreakable', {
      lookups: lookups(refused),
      parents: parents(refused),
      children: list(refused.map((lookup) => lookup.object)),
    });
  }
  const said = [
    ...(filledIn.length > 0
      ? [t('forgeRun.review.cycle.filledIn', { lookups: lookups(filledIn) })]
      : []),
    ...(leftEmpty.length > 0
      ? [
          t('forgeRun.review.cycle.leftEmpty', {
            lookups: lookups(leftEmpty),
            parents: parents(leftEmpty),
          }),
        ]
      : []),
  ];
  return said.length > 0 ? said.join(' ') : cycle.description;
}

/**
 * What discovery could not read of an object, in the language of the page,
 * the org's own words after it; any other error as it came.
 */
export function nodeErrorWords(t: TFunction, error: string): string {
  const read = readForgeNodeError(error);
  if (read === undefined) return error;
  return t(`forgeRun.nodeErrors.${read.what}`, {
    why: read.why ?? t('forgeRun.nodeErrors.noReason'),
  });
}
