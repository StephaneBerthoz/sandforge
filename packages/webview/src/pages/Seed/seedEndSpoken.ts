import type { TFunction } from 'i18next';
import type { SeedExecutionResult } from '@sandforge/shared';
import { seedOutcomeSentence } from './SeedOutcome';

/**
 * How a seed ended, as a screen reader hears it: the sentence its results
 * open on, and why it stopped when its own file stopped it. Told in counts of
 * its own, one seed was heard short and read whole.
 *
 * @param planned - The records it set out to create.
 * @param org - The org it wrote to, as the user knows it; empty when unknown.
 */
export function seedEndSpoken(
  t: TFunction,
  result: Pick<
    SeedExecutionResult,
    'cancelled' | 'stoppedByFile' | 'totalRecordsCreated' | 'totalRecordsFailed'
  >,
  planned: number,
  org: string,
): string {
  const byFile = result.stoppedByFile !== undefined;
  const said = seedOutcomeSentence(t, {
    stopped: byFile || result.cancelled === true,
    created: result.totalRecordsCreated,
    failed: result.totalRecordsFailed,
    planned,
    org,
  });
  return byFile ? [said, t('seed.results.stoppedByFile')].join(' ') : said;
}
