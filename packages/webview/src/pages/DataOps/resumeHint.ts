import type { DataOpsAnonymizeCoverageResponse, MaskingResumeObject } from '@sandforge/shared';
import { formatNumber, formatStoredDate, uiLocale } from '../../utils/formatters';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * The run a resume would carry on, as the coverage, or the error that stopped
 * it, names it: that one does not say of an object whether it was read whole.
 */
type ResumePoint = Pick<
  NonNullable<DataOpsAnonymizeCoverageResponse['payload']['checkpoint']>,
  'savedAt' | 'rebuilt'
> & { objects?: ReadonlyArray<Partial<MaskingResumeObject>> };

/**
 * How many records the last run left though it read every one: those the org
 * refused, or that came while it ran (`toRetry`); and those it masked whose
 * history and posts it had still to delete (`historyOf`). None when it
 * stopped before its end, or does not say.
 */
function leftByAWholeRun(objects: ResumePoint['objects'], what: 'toRetry' | 'historyOf'): number {
  if (!objects?.length || objects.some((o) => !o.done || o.toReadBack || o.putBack)) return 0;
  return objects.reduce((sum, o) => sum + (o[what] ?? 0), 0);
}

/**
 * What the last run left, and what Resume and Apply would do of it. A run the
 * org had refused records of read "stopped before the end", having read all;
 * so did one that had only history and posts left to delete.
 */
export function resumeHintWords(checkpoint: ResumePoint, t: Translate): string {
  const date =
    formatStoredDate(checkpoint.savedAt, (d) => d.toLocaleString(uiLocale())) ??
    t('common.dateUnknown');
  if (checkpoint.rebuilt) return t('dataops.resumeMadeAgain', { date });
  const said = (key: 'resumeRefusedRecords' | 'resumeHistoryLeft', count: number): string =>
    t(`dataops.${key}`, { date, count, formatted: formatNumber(count) });
  const left = leftByAWholeRun(checkpoint.objects, 'toRetry');
  if (left > 0) return said('resumeRefusedRecords', left);
  const undeleted = leftByAWholeRun(checkpoint.objects, 'historyOf');
  return undeleted > 0 ? said('resumeHistoryLeft', undeleted) : t('dataops.resumeHint', { date });
}
