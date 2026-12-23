import type { TFunction } from 'i18next';

import type { ForgeRunAnonymizationChoice } from './forgeRunMode';

/**
 * What a run that anonymizes copies as it is all the same, by its mode, in
 * the words of the command line; undefined for one that does not anonymize,
 * which copies every field. No list of fields says it: SandForge names those
 * it recognizes, and a page that counted them alone said "none" of a clone
 * that copied every account's name.
 *
 * Its own module: the form starts a run with `forgeRunMode`, and does not load
 * the texts of the run screens.
 */
export function copiedAllTheSame(
  t: TFunction,
  run: ForgeRunAnonymizationChoice | null | undefined,
): string | undefined {
  if (run?.anonymizePII !== true) return undefined;
  return run.anonymizationMode === 'everything'
    ? t('forgeRun.personalLeft.everything')
    : t('forgeRun.personalLeft.standard');
}
