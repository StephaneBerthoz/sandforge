import { refusalWords, type SyncNoteValue, type SyncNoteWords } from '@sandforge/shared';
import type { TFunction } from 'i18next';
import { formatNumber } from './formatters';

/** What holds a figure: the rest is a name, or someone's words. */
const FIGURES: ReadonlySet<string> = new Set(['number', 'max', 'over', 'objects', 'size']);

/** What a sentence holds under one name, as the page writes it. */
function paramWords(t: TFunction, name: string, value: SyncNoteValue): string | number {
  if (typeof value === 'object') return value.map((each) => sentence(t, each)).join(' ');
  if (typeof value !== 'string') return value;
  if (FIGURES.has(name)) return formatNumber(Number(value.replace(/,/g, '')));
  // A reason is the org's own words, or one of SandForge's.
  return name === 'why' ? refusalText(t, value) : value;
}

function sentence(t: TFunction, { key, params }: SyncNoteWords): string {
  return t(
    key,
    Object.fromEntries(
      Object.entries(params).map(([name, value]) => [name, paramWords(t, name, value)]),
    ),
  );
}

/** What each line of a list is written after. */
const ITEM = '- ';

/**
 * What SandForge refused, or left out, in the language of the page: as it came
 * when it is what an org answered, or a sentence the page does not know. One
 * that lists what is wrong, a line each, is said line by line.
 */
export function refusalText(t: TFunction, text: string): string {
  if (text.includes('\n')) {
    return text
      .split('\n')
      .map((line) =>
        line.startsWith(ITEM)
          ? `${ITEM}${refusalText(t, line.slice(ITEM.length))}`
          : refusalText(t, line),
      )
      .join('\n');
  }
  return (
    refusalWords(text)
      ?.map((each) => sentence(t, each))
      .join(' ') ?? text
  );
}
