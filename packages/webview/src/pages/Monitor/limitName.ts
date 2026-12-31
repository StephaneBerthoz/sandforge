import type { TFunction } from 'i18next';
import { formatNumber, formatSizeMB } from '../../utils/formatters';

/** The catalogue key of each trended limit's name (`MONITOR_KEY_LIMITS`). */
const LIMIT_NAME_KEYS: Readonly<Record<string, string>> = {
  DailyApiRequests: 'monitor.trendNames.dailyApiRequests',
  DataStorageMB: 'monitor.trendNames.dataStorage',
  FileStorageMB: 'monitor.trendNames.fileStorage',
  DailyBulkApiBatches: 'monitor.trendNames.dailyBulkApiBatches',
  DailyBulkV2QueryJobs: 'monitor.trendNames.dailyBulkV2QueryJobs',
  DailyAsyncApexExecutions: 'monitor.trendNames.dailyAsyncApexExecutions',
};

/**
 * What the page calls a limit. Those the catalogue names are said in the
 * reader's language, the same on the trend, the predictions and the list of
 * limits; one it does not name keeps the name Salesforce gives it.
 */
export function limitName(name: string, t: TFunction): string {
  const key = LIMIT_NAME_KEYS[name];
  return key === undefined ? name : t(key);
}

/** How much of a limit, or its ceiling: storage carries its unit, which only its API name said. */
export function limitFigure(name: string, value: number): string {
  return name.endsWith('MB') ? formatSizeMB(value) : formatNumber(value);
}
