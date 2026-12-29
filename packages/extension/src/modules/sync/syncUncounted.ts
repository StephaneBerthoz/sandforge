import { heavyReadAdvice } from './syncReadCap.js';

/**
 * The code of a run stopped before its first write because the records it
 * would write could not be counted: past what the target takes or not, it
 * could not be told.
 */
export const SYNC_COUNT_UNREAD = 'SYNC_COUNT_UNREAD';

/**
 * What such a run is stopped with, and what gets the count through where the
 * org gave up on it. Its dry run says the same: it said the count failed and
 * that a real run would go.
 *
 * @param unread - Why, in the org's words, with or without the advice a
 *   simulation puts after them (`SyncSimulationResult.writeCheckUnread`).
 */
export function uncountedWords(unread: string): string {
  const advice = heavyReadAdvice(unread);
  const why = advice !== '' && unread.endsWith(advice) ? unread.slice(0, -advice.length) : unread;
  return `The records to write could not be counted (${why}), so nothing was written.${advice}`;
}
