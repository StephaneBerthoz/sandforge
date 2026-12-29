import type { TFunction } from 'i18next';
import { formatStoredDate } from './formatters';

/** When a run began, as a sentence names the run by it: the day and the minute, on this machine's clock. */
export function runTimeText(t: TFunction, startedAt: string): string {
  return formatStoredDate(startedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown');
}
