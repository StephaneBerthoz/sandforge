import type { NotificationMessage, RestoreNotice } from '@sandforge/shared';
import { formatNumber } from './formatters';
import { LIMIT_ALERT_KEYS } from './limitAlerts';

/**
 * The host notifications said in the interface language, by the code they
 * carry: their message, with the figures and names they come with, and their
 * title where it is more than a module's name. A failed import or sign-in has
 * a title alone here: why it failed is worded by the facts it carries
 * (`orgFailureWords`). One that carries none is shown as it came, in English:
 * what Salesforce, the CLI or the network answered, or what an `sf` that
 * printed nothing is, for a bug report. A notification with a code not listed
 * here shows the host's words, which are English — the first extraction's salt
 * was titled "Frozen dataset salt" in every language over a translated message.
 * The keys are in `common`, which every panel starts with: any panel can be the
 * one the notification reaches, and Frozen's namespace comes only with its page.
 */
export const NOTIFICATION_CODE_KEYS: Readonly<
  Record<
    string,
    {
      message?: string;
      title?: string;
      /** Its message where it gives a reason, held as `said`: why a run failed, what stopped it. */
      why?: string;
    }
  >
> = {
  AUTOPILOT_NOT_READY: { message: 'common.refusal.autopilotNotReady' },
  AUTOPILOT_NOT_RUNNING: { message: 'common.autopilotToasts.notRunning' },
  AUTOPILOT_NO_PLAN: { message: 'common.autopilotToasts.noPlan' },
  AUTOPILOT_NO_REPORT_DATA: { message: 'common.autopilotToasts.noReportData' },
  AUTOPILOT_NO_SCAN: { message: 'common.autopilotToasts.noScan' },
  AUTOPILOT_OBJECT_SKIPPED: { message: 'common.autopilotToasts.objectSkipped' },
  AUTOPILOT_PAUSED: { message: 'common.autopilotToasts.paused' },
  AUTOPILOT_PAUSE_FAILED: { why: 'common.autopilotToasts.pauseFailed' },
  AUTOPILOT_PLAN_FAILED: { why: 'common.autopilotToasts.planFailed' },
  AUTOPILOT_REPORT_FAILED: { why: 'common.autopilotToasts.reportFailed' },
  AUTOPILOT_RESUMED: { message: 'common.autopilotToasts.resumed' },
  AUTOPILOT_RESUME_FAILED: { why: 'common.autopilotToasts.resumeFailed' },
  AUTOPILOT_RUN_FAILED: { why: 'common.autopilotToasts.runFailed' },
  AUTOPILOT_SCAN_FAILED: { why: 'common.autopilotToasts.scanFailed' },
  AUTOPILOT_SKIP_FAILED: { why: 'common.autopilotToasts.skipFailed' },
  BACKUP_CANCELLED: {
    message: 'common.backupToasts.cancelled',
    title: 'common.backupToasts.title',
  },
  BACKUP_READ_TOO_HEAVY: {
    message: 'common.backupToasts.tooHeavy',
    title: 'common.backupToasts.title',
  },
  BACKUP_SLICE_CUT_SHORT: {
    message: 'common.backupToasts.cutShort',
    title: 'common.backupToasts.title',
  },
  BACKUP_SLICE_NOT_TAKEN: {
    message: 'common.backupToasts.notTaken',
    title: 'common.backupToasts.title',
  },
  BACKUP_SLICE_NOT_WRITTEN: {
    message: 'common.backupToasts.notWritten',
    title: 'common.backupToasts.title',
  },
  BACKUP_TOO_MANY_ROWS: {
    message: 'common.backupToasts.tooManyRows',
    title: 'common.backupToasts.title',
  },
  DUPLICATE_ITEMS_WRITTEN: { message: 'common.masking.duplicateItems', title: 'nav.dataops' },
  DUPLICATE_SETS_WRITTEN: { message: 'common.masking.duplicateSets', title: 'nav.dataops' },
  DUPLICATES_UNREAD: { message: 'common.masking.duplicatesUnread', title: 'nav.dataops' },
  RESTORE_FIELDS_NOT_COMPARED: {
    message: 'common.restoreEnded.notCompared',
    title: 'nav.dataops',
  },
  RESTORE_SYNC_FIELDS_NOT_COMPARED: {
    message: 'common.restoreEnded.notComparedSync',
    title: 'nav.dataops',
  },
  RESTORE_BROKE_AFTER: { message: 'common.restoreEnded.broke', title: 'nav.dataops' },
  FROZEN_SALT_CREATED: {
    message: 'common.frozenSalt.created',
    title: 'common.frozenSalt.createdTitle',
  },
  FROZEN_SAS_IN_HOME_REPOSITORY: {
    message: 'common.frozenSas.homeVersioned',
    title: 'common.frozenSas.homeVersionedTitle',
  },
  HOME_IN_REPOSITORY: {
    message: 'common.homeInGit.message',
    title: 'common.homeInGit.title',
  },
  MASKING_NOT_TOLD: {
    message: 'common.stoppedMasking.notTold',
    title: 'common.stoppedMasking.title',
  },
  // What a rewind, its undo or the removal of a Sync run told a masking left stopped.
  MASKING_SET_MASKS_AGAIN: {
    message: 'common.stoppedMasking.masksAgain',
    title: 'common.stoppedMasking.title',
  },
  MASKING_SET_NEVER_READ: {
    message: 'common.stoppedMasking.neverRead',
    title: 'common.stoppedMasking.title',
  },
  MASKING_SET_READS_AGAIN: {
    message: 'common.stoppedMasking.readsAgain',
    title: 'common.stoppedMasking.title',
  },
  MASKING_STARTS_OVER: {
    message: 'common.stoppedMasking.startsOver',
    title: 'common.stoppedMasking.title',
  },
  NO_CLI_ORGS: { message: 'common.noCliOrgs.message', title: 'common.noCliOrgs.title' },
  ORG_CONNECTED: {
    message: 'common.orgToasts.connected',
    title: 'common.orgToasts.connectedTitle',
  },
  ORG_IMPORT_FAILED: { title: 'common.orgToasts.importFailedTitle' },
  ORG_SIGN_IN_FAILED: { title: 'common.orgToasts.signInFailedTitle' },
  ORG_UNKNOWN: { message: 'common.orgToasts.unknown', title: 'common.orgToasts.unknownTitle' },
  ORG_UNREADABLE: { title: 'common.orgToasts.unreadableTitle' },
  ORGS_IMPORTED: { message: 'common.orgToasts.imported', title: 'common.orgToasts.importTitle' },
  ORGS_NOT_IMPORTED: { title: 'common.orgToasts.notImportedTitle' },
  QUICK_SYNC_STARTING: {
    message: 'common.syncToasts.quickSyncStarting',
    title: 'common.syncToasts.quickSyncTitle',
  },
  RECORDS_BROUGHT_BACK: {
    message: 'common.restoreToasts.broughtBack',
    title: 'common.restoreToasts.title',
  },
  RECORDS_BROUGHT_BACK_AT_LEAST: {
    message: 'common.restoreToasts.broughtBackAtLeast',
    title: 'common.restoreToasts.title',
  },
  SF_CLI_NOT_FOUND: { message: 'common.orgToasts.cliMissing' },
  SF_CLI_TIMED_OUT: { message: 'common.orgToasts.cliTimedOut' },
  SYNC_READ_CUT: { message: 'common.syncToasts.readCut' },
  SYNC_READ_CUT_AT_MOST: { message: 'common.syncToasts.readCutAtMost' },
  SYNC_SCHEDULE_CANCELLED: {
    message: 'common.scheduleToasts.cancelled',
    why: 'common.scheduleToasts.cancelledWhy',
    title: 'common.scheduleToasts.cancelledTitle',
  },
  SYNC_SCHEDULE_COMPLETED: {
    message: 'common.scheduleToasts.completed',
    title: 'common.scheduleToasts.completedTitle',
  },
  SYNC_SCHEDULE_CONFIG_GONE: {
    message: 'common.scheduleToasts.configGone',
    title: 'common.scheduleToasts.failedTitle',
  },
  SYNC_SCHEDULE_STOPPED: {
    message: 'common.scheduleToasts.stopped',
    why: 'common.scheduleToasts.cancelledWhy',
    title: 'common.scheduleToasts.stoppedTitle',
  },
  SYNC_SCHEDULE_FAILED: {
    message: 'common.scheduleToasts.failed',
    why: 'common.scheduleToasts.why',
    title: 'common.scheduleToasts.failedTitle',
  },
  SYNC_SCHEDULE_FIELDS_SINCE: {
    why: 'common.scheduleToasts.why',
    title: 'common.scheduleToasts.fieldsSinceTitle',
  },
  SYNC_SCHEDULE_NAMES_UNREAD: {
    why: 'common.scheduleToasts.why',
    title: 'common.scheduleToasts.namesUnreadTitle',
  },
  SYNC_SCHEDULE_PART_COPIED: {
    why: 'common.scheduleToasts.why',
    title: 'common.scheduleToasts.partCopiedTitle',
  },
  SYNC_SCHEDULE_SKIPPED: {
    message: 'common.scheduleToasts.skipped',
    why: 'common.scheduleToasts.why',
    title: 'common.scheduleToasts.skippedTitle',
  },
  SYNC_SCHEDULE_STARTED: {
    message: 'common.scheduleToasts.started',
    title: 'common.scheduleToasts.startedTitle',
  },
  SYNC_SCHEDULE_TEXTS_OWED: {
    why: 'common.scheduleToasts.why',
    title: 'common.scheduleToasts.textsOwedTitle',
  },
  SYNC_SCHEDULE_WITH_ERRORS: {
    message: 'common.scheduleToasts.withErrors',
    why: 'common.scheduleToasts.why',
    title: 'common.scheduleToasts.withErrorsTitle',
  },
  // The alert of a limit over its threshold, by the limit it watches.
  ...Object.fromEntries(
    Object.entries(LIMIT_ALERT_KEYS).map(([definition, message]) => [
      definition,
      { message, title: 'common.limitAlerts.title' },
    ]),
  ),
};

/** What a notification's wording is filled with, its numbers as the page writes them: i18next writes `count` itself. */
export function writtenParams(
  params: Record<string, string | number> = {},
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => [
      name,
      name !== 'count' && typeof value === 'number' ? formatNumber(value) : value,
    ]),
  );
}

/** A sentence closed as the language closes one, where it came without its stop. */
const closed = (text: string): string =>
  /[.。!?…]$/.test(text)
    ? text
    : `${text}${/[\u3040-\u30ff\u4e00-\u9fff]$/.test(text) ? '。' : '.'}`;

/**
 * What a notification says by its code, or nothing when no wording holds it:
 * the message is then what the host wrote.
 *
 * @param say - How a sentence of the host is said in the interface language.
 */
export function codedWords(
  { code, params, said = [] }: Pick<NotificationMessage['payload'], 'code' | 'params' | 'said'>,
  t: (key: string, options?: Record<string, unknown>) => string,
  say: (text: string) => string,
): string | undefined {
  const keys = code === undefined ? undefined : NOTIFICATION_CODE_KEYS[code];
  if (keys?.why && said.length > 0) {
    const why = said.map((text) => closed(say(text))).join(' ');
    return t(keys.why, { ...writtenParams(params), said: why });
  }
  return keys?.message ? t(keys.message, writtenParams(params)) : undefined;
}

/** What a restore says beside its own words, each in those of the notification that says it alone. */
export function noticesWords(
  notices: readonly RestoreNotice[] = [],
  t: (key: string, options?: Record<string, unknown>) => string,
): string[] {
  return notices.flatMap(({ code, params }) => {
    const words = NOTIFICATION_CODE_KEYS[code]?.message;
    return words ? [t(words, writtenParams(params))] : [];
  });
}
