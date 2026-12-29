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
 * refused, or that came while it ran. None when it stopped before its end, or
 * does not say.
 */
function leftByAWholeRun(objects: ResumePoint['objects']): number {
  if (!objects?.length || objects.some((o) => !o.done || o.toReadBack || o.putBack)) return 0;
  return objects.reduce((sum, o) => sum + (o.toRetry ?? 0), 0);
}

/**
 * What the last run left, and what Resume and Apply would do of it. A run the
 * org had refused records of read "stopped before the end", having read all.
 */
export function resumeHintWords(checkpoint: ResumePoint, t: Translate): string {
  const date =
    formatStoredDate(checkpoint.savedAt, (d) => d.toLocaleString(uiLocale())) ??
    t('common.dateUnknown');
  if (checkpoint.rebuilt) return t('dataops.resumeMadeAgain', { date });
  const left = leftByAWholeRun(checkpoint.objects);
  return left > 0
    ? t('dataops.resumeRefusedRecords', { date, count: left, formatted: formatNumber(left) })
    : t('dataops.resumeHint', { date });
}
