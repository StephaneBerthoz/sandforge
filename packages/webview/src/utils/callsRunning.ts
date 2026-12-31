import {
  RESTORE_HELD_KEYS,
  restoreHeldWords,
  type ForgeCallUnderway,
  type SyncNoteValue,
  type SyncNoteWords,
} from '@sandforge/shared';

import { formatNumber, localInstant } from './formatters';
import { semicolon } from '../i18n/typography';

/** Translate a key with interpolation, `i18n.t` or a page's own `t`. */
type Say = (key: string, options?: Record<string, unknown>) => string;

/** What a sentence holds, itself a sentence of its own or a text. */
const heldIn = (value: SyncNoteValue, t: Say): string | number =>
  typeof value === 'object'
    ? value.map((each) => callRunningText(each, t)).join(semicolon())
    : value;

/** One call the org may still be running, or whose calls they are, in the interface language. */
export function callRunningText({ key, params }: SyncNoteWords, t: Say): string {
  const { count, apiName, until, ...held } = params;
  return t(key, {
    ...Object.fromEntries(Object.entries(held).map(([name, value]) => [name, heldIn(value, t)])),
    ...(typeof count === 'number' ? { count, formatted: formatNumber(count) } : {}),
    ...(apiName === undefined ? {} : { object: apiName }),
    // To the second: asked again within the minute it names, a wait is not over.
    ...(typeof until === 'string' ? { until: localInstant(until, 'medium') } : {}),
  });
}

/** What opens on a word of ours, not on the name of an object, which keeps its case. */
const OPENS_ON_A_WORD: ReadonlySet<string> = new Set([
  'common.callsRunning.ofRun',
  'common.callsRunning.noteUnread',
]);

/** One call as a sentence of its own: its capital, and its full stop. */
function sentenceOf(call: SyncNoteWords, t: Say): string {
  const words = callRunningText(call, t);
  return OPENS_ON_A_WORD.has(call.key)
    ? `${words.charAt(0).toLocaleUpperCase()}${words.slice(1)}.`
    : `${words}.`;
}

/**
 * Why a restore of DataOps waits, in the interface language: whose calls the
 * org may still be running over the records of the backup, each of them, and
 * when to ask again. The extension's sentence is English. Undefined of any
 * other refusal, and of one a part of which is not known.
 */
export function restoreHeldText(code: string | null, message: string, t: Say): string | undefined {
  if (code !== 'RESTORE_CALL_UNDERWAY') return undefined;
  return restoreHeldWords(message)
    ?.map((each) =>
      RESTORE_HELD_KEYS.has(each.key) ? callRunningText(each, t) : sentenceOf(each, t),
    )
    .join(' ');
}

/** The calls of one object, as one: their rows, when the last one went, and when it is over. */
function byObject(calls: readonly ForgeCallUnderway[]): ForgeCallUnderway[] {
  const objects = new Map<string, ForgeCallUnderway>();
  for (const call of calls) {
    const known = objects.get(call.objectApiName);
    objects.set(
      call.objectApiName,
      known === undefined
        ? call
        : { ...(call.until > known.until ? call : known), rows: known.rows + call.rows },
    );
  }
  return [...objects.values()];
}

/**
 * Why a clone is not removed, or not retried, while its target may still be
 * running calls it sent, in the interface language: the rows of each object
 * that went in them, and from when to ask again. Undefined of a refusal that
 * names no such call.
 *
 * @param calls - What the refusal carries under `callsRunning`.
 */
export function callsHoldWords(
  calls: unknown,
  asked: 'removal' | 'retry',
  t: Say,
): string | undefined {
  if (!Array.isArray(calls) || calls.length === 0) return undefined;
  const running = byObject(calls as ForgeCallUnderway[]);
  const until = running.map((call) => call.until).reduce((a, b) => (b > a ? b : a));
  return [
    ...running.map(({ objectApiName, rows, sentAt }) =>
      t('common.callsRunning.rows', {
        count: rows,
        formatted: formatNumber(rows),
        object: objectApiName,
        at: localInstant(sentAt, 'medium'),
      }),
    ),
    t(asked === 'removal' ? 'common.callsRunning.removeFrom' : 'common.callsRunning.retryFrom', {
      until: localInstant(until, 'medium'),
    }),
  ].join(' ');
}
