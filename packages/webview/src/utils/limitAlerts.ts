import type { TFunction } from 'i18next';
import type { AlertInstance } from '@sandforge/shared';

/**
 * What the alert of each limit the extension watches says, by its definition.
 * The keys are in `common`, and this file apart from the Monitor page: the
 * toast of an alert can reach any panel, and what words it loads with each.
 */
export const LIMIT_ALERT_KEYS: Readonly<Record<string, string>> = {
  'alert-api-critical': 'common.limitAlerts.api',
  'alert-storage-critical': 'common.limitAlerts.dataStorage',
  'alert-async-critical': 'common.limitAlerts.asyncApex',
  'alert-email-warning': 'common.limitAlerts.workflowEmails',
  'alert-filestorage-critical': 'common.limitAlerts.fileStorage',
};

/** What an alert says, in the page's language: the extension's words are English. */
export function alertWords(t: TFunction, alert: AlertInstance): string {
  const key = LIMIT_ALERT_KEYS[alert.definitionId];
  return key ? t(key, { value: alert.currentValue }) : alert.message;
}
