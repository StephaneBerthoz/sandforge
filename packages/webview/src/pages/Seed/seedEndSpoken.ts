import type { TFunction } from 'i18next';
import type { SeedExecutionResult } from '@sandforge/shared';

/**
 * How a seed ended, as a screen reader hears it: its status, the records it
 * wrote of those it set out to, and why it stopped when its own file stopped
 * it. Such a seed, which nobody cancelled, was said "Cancelled".
 *
 * @param planned - The records it set out to create.
 */
export function seedEndSpoken(
  t: TFunction,
  result: Pick<
    SeedExecutionResult,
    'status' | 'cancelled' | 'stoppedByFile' | 'totalRecordsCreated'
  >,
  planned: number,
): string {
  const byFile = result.stoppedByFile !== undefined;
  const said = t('a11y.runOutcome', {
    outcome: byFile
      ? t('home.opStatus.stopped')
      : result.cancelled
        ? t('home.opStatus.cancelled')
        : result.status === 'success'
          ? t('seed.complete')
          : result.status === 'partial'
            ? t('seed.partial')
            : t('seed.failed'),
    written: result.totalRecordsCreated,
    total: planned,
  });
  return byFile ? [said, t('seed.results.stoppedByFile')].join(' ') : said;
}
