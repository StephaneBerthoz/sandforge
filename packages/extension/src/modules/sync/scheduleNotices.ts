/** What a schedule tells, by the code the panels word it by: its level, and its title in the log. */
const NOTICES = {
  SYNC_SCHEDULE_CONFIG_GONE: ['error', 'Sync schedule failed'],
  SYNC_SCHEDULE_STARTED: ['info', 'Sync schedule started'],
  SYNC_SCHEDULE_SKIPPED: ['info', 'Sync schedule skipped'],
  SYNC_SCHEDULE_CANCELLED: ['info', 'Sync schedule cancelled'],
  SYNC_SCHEDULE_FAILED: ['error', 'Sync schedule failed'],
  SYNC_SCHEDULE_STOPPED: ['error', 'Sync schedule stopped before its end'],
  SYNC_SCHEDULE_WITH_ERRORS: ['warning', 'Sync schedule completed with errors'],
  SYNC_SCHEDULE_PART_COPIED: ['warning', 'Sync schedule copied part of the source'],
  SYNC_SCHEDULE_NAMES_UNREAD: ['warning', 'Sync schedule did not read every name'],
  SYNC_SCHEDULE_COMPLETED: ['success', 'Sync schedule completed'],
  SYNC_SCHEDULE_TEXTS_OWED: ['warning', 'Sync schedule completed, with texts still not written'],
  SYNC_SCHEDULE_FIELDS_SINCE: ['warning', 'Sync schedule completed, with values still not written'],
} as const satisfies Record<string, readonly [ScheduleNotice['level'], string]>;

/** The code of what a schedule tells. */
export type ScheduleNoticeCode = keyof typeof NOTICES;

/** Every code of what a schedule tells. */
export const SCHEDULE_NOTICES = Object.keys(NOTICES) as ScheduleNoticeCode[];

/** What a schedule tells whoever has a panel open. */
export interface ScheduleNotice {
  level: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message: string;
  /** What a panel says it by, in the interface language. */
  words: { code: ScheduleNoticeCode; params: { name: string }; said?: string[] };
}

/**
 * A notification of a schedule: its name, then why.
 *
 * @param name - The schedule's name.
 * @param said - Why, in the run's or the org's own sentences.
 * @param alone - What is said when none of them did, and what goes on after them.
 */
export function scheduleNotice(
  code: ScheduleNoticeCode,
  name: string,
  said: readonly string[] = [],
  { instead, after }: { instead?: string; after?: string } = {},
): ScheduleNotice {
  const [level, title] = NOTICES[code];
  const why = said.length > 0 ? said.join('; ') : instead;
  return {
    level,
    title,
    message: [why === undefined ? name : `${name}: ${why}`, after]
      .filter((part) => part !== undefined)
      .join(' '),
    words: { code, params: { name }, ...(said.length > 0 ? { said: [...said] } : {}) },
  };
}
