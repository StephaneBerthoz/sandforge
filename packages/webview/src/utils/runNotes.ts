import type { TFunction } from 'i18next';
import {
  namedAndMore,
  rowNoteWords,
  runNoteWords,
  runTitleWords,
  type SyncNoteValue,
  type SyncNoteWords,
} from '@sandforge/shared';

/** What holds the names of fields or of records, five at most and a count of the others. */
const NAMES: ReadonlySet<string> = new Set(['field', 'fields', 'names', 'parents']);
/** What holds a list of which any one will do, or none is: said with "or". */
const CHOICES: ReadonlySet<string> = new Set(['ways', 'quotes']);

/** What a sentence holds under a name: a list said item by item, ways out as so many choices. */
function heldText(t: TFunction, name: string, value: SyncNoteValue): string | number {
  if (typeof value === 'object') {
    const joined = CHOICES.has(name) ? 'runNotes.or' : 'runNotes.and';
    return value
      .map((item) => sentence(t, item))
      .reduceRight((rest, first) => t(joined, { first, rest }));
  }
  // A reason may end on what the run says of it in its turn; of the calls of an
  // update that failed, there is one a call.
  if (name === 'why' || name === 'again') {
    return String(value)
      .split(' | ')
      .map((one) => runNoteText(t, one))
      .join(' | ');
  }
  const cut = NAMES.has(name) ? namedAndMore(value) : undefined;
  return cut === undefined ? value : t('runNotes.andMore', cut);
}

/** One sentence, the lists it holds said before it; an option it names read off the page. */
function sentence(t: TFunction, { key, params }: SyncNoteWords): string {
  const held = Object.entries(params).map(([name, value]): [string, string | number] => [
    name,
    heldText(t, name, value),
  ]);
  return t(key, {
    keepOption: t('runResults.contactPoints.keep'),
    neutralizeOption: t('runNotes.ways.neutralize'),
    deleteOption: t('runNotes.ways.delete'),
    ...Object.fromEntries(held),
  });
}

/**
 * A line of a results page, in the interface language when the run wrote it
 * or its end: why a refused row is linked to no record, what has it written,
 * what a row was held back with, why an object of a seed was skipped. What
 * the target said, before it or in it, stays as it came, as does a line no
 * wording recognizes.
 *
 * @param t - The page's translator.
 * @param text - The line as the run wrote it.
 */
export function runNoteText(t: TFunction, text: string): string {
  const row = rowNoteWords(text);
  if (row !== undefined) {
    const note = [row, ...(row.then ?? [])]
      .map(({ key, params: { why, ...held } }) =>
        t(key, why === undefined ? held : { ...held, why: runNoteText(t, String(why)) }),
      )
      .join(' ');
    return row.after ? `${runNoteText(t, row.after.text)}${row.after.joint}${note}` : note;
  }
  const said = runNoteWords(text);
  if (said === undefined) return text;
  const before = said.before.trimEnd();
  const words = said.words.map((each) => sentence(t, each)).join(' ');
  return `${before === '' ? '' : `${runNoteText(t, before)} `}${words}${said.after}`;
}

/**
 * What a line of a clone's results is about, in the interface language when the
 * run named it itself: a lookup and how many records hold it, a call that
 * broke, the files. The name of one record is shown as it came.
 *
 * @param t - The page's translator.
 * @param text - The title as the run wrote it.
 */
export function runTitleText(t: TFunction, text: string): string {
  const words = runTitleWords(text);
  return words === undefined ? text : sentence(t, words);
}
