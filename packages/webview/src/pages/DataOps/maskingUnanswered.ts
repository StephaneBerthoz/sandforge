import type { TFunction } from 'i18next';
import type { MaskingUnanswered } from '@sandforge/shared';
import { formatNumber, formatStoredDate, uiLocale } from '../../utils/formatters';

/** Whether the org may still be running the call, by this machine's clock, which dated it. */
function mayStillRun({ until }: MaskingUnanswered): boolean {
  return until !== undefined && Date.parse(until) > Date.now();
}

/**
 * That the org may mask, or may have masked, the records of the call a
 * masking stopped during, which got no answer: they are counted among those
 * it left with their values.
 */
export function mayMaskWords(t: TFunction, unanswered: MaskingUnanswered): string {
  const { records, until } = unanswered;
  const count = { count: records, formatted: formatNumber(records) };
  if (!mayStillRun(unanswered)) return t('dataops.waiting.mayHaveMasked', count);
  const time = formatStoredDate(until, (d) => d.toLocaleString(uiLocale()));
  return t('dataops.waiting.mayStillMask', { ...count, time: time ?? t('common.dateUnknown') });
}

/** {@link mayMaskWords}, and how their values come back. */
export function unansweredWords(t: TFunction, unanswered: MaskingUnanswered): string {
  const back = !unanswered.inBackup
    ? 'dataops.waiting.noBackup'
    : mayStillRun(unanswered)
      ? 'dataops.waiting.restoreFrom'
      : 'dataops.waiting.restoreNow';
  return `${mayMaskWords(t, unanswered)} ${t(back)}`;
}
