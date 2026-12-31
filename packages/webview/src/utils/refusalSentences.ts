import type { SyncNoteValue, SyncNoteWords } from '@sandforge/shared';
import { semicolon } from '../i18n/typography';
import { callRunningText } from './callsRunning';
import { formatNumber, localInstant } from './formatters';

/** Translates a key in the interface language. */
export type Translate = (key: string, options?: Record<string, unknown>) => string;

/** What holds a count, written by the language: the rest is a name, or the words of the org. */
const COUNTS: ReadonlySet<string> = new Set(['number', 'max', 'of', 'at', 'held']);

/** What a sentence holds under a name, as the language writes it. */
function written(name: string, value: SyncNoteValue, t: Translate): string {
  if (typeof value === 'object') {
    // A call the org may still be running, with when to ask again, is a sentence of its own.
    return name === 'calls'
      ? value.map((call) => callRunningText(call, t)).join('. ')
      : value.map((item) => sentence(item, t, {})).join(semicolon());
  }
  const text = String(value);
  if (COUNTS.has(name)) return formatNumber(Number(text.replace(/,/g, '')));
  // When something began, or was last seen to move, is kept in UTC.
  if (name === 'startedAt') return localInstant(text);
  // The names of fields came in the brackets of a list.
  return name === 'fields' ? text.replace(/^\[|\]$/g, '') : text;
}

function sentence(
  { key, params }: SyncNoteWords,
  t: Translate,
  labels: Record<string, string>,
): string {
  const held = Object.entries(params).map(([name, value]) => [name, written(name, value, t)]);
  return t(key, { ...labels, ...(Object.fromEntries(held) as Record<string, string>) });
}

/**
 * A refusal the extension wrote in English, said in the interface language:
 * its sentences in order, each with what it holds.
 *
 * @param labels - The words of the boxes and buttons its sentences name.
 */
export function refusalSentences(
  words: readonly SyncNoteWords[],
  t: Translate,
  labels: Record<string, string> = {},
): string {
  return words.map((each) => sentence(each, t, labels)).join(' ');
}
