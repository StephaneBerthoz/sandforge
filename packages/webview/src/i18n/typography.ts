import type { PostProcessorModule } from 'i18next';

import { uiLocale } from '../utils/formatters';

/**
 * How a sentence is punctuated once its values are in: the last thing done to
 * every text of the catalogues, so that no page does it by hand.
 *
 * A text of ours holds the sentence of someone else — an org's refusal, the
 * reason a read failed — and ends with its own full stop: "The simulation
 * stopped at Account: Nothing was written.. A run would stop there too."
 * French sets its colon apart from the word before it, and that space must
 * not break: a line began with ": 0".
 */

/** The values that carry a sentence said elsewhere, by the names the texts give them. */
const SENTENCES: ReadonlySet<string> = new Set([
  'detail',
  'error',
  'message',
  'reason',
  'refusal',
  'said',
  'why',
]);

const ENDS_A_SENTENCE = /[.!?…。！？]$/u;

/**
 * `text` with one mark where a value and the text around it each brought
 * theirs. A value that ends a sentence takes the full stop written after it;
 * a sentence quoted before a comma, a colon or a closing bracket gives up its
 * own.
 *
 * @param text - The text, its values already in.
 * @param values - The values it was given, by name.
 */
export function settleStops(text: string, values: Readonly<Record<string, unknown>>): string {
  let settled = text;
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'string' || value.length < 2 || !ENDS_A_SENTENCE.test(value)) continue;
    for (const stop of ['.', '。']) settled = settled.split(`${value}${stop}`).join(value);
    if (!SENTENCES.has(name) || !/[^.。][.。]$/u.test(value)) continue;
    for (const mark of [',', ';', ':', ')', '、', '）', '：']) {
      settled = settled.split(`${value}${mark}`).join(`${value.slice(0, -1)}${mark}`);
    }
  }
  return settled;
}

/** What follows a mark that ends or cuts a sentence: a space, a closing sign, or nothing. */
const AFTER_A_MARK = String.raw`(?=[\s).,\]»”"'’…]|$)`;
const BEFORE_COLON = new RegExp(` :${AFTER_A_MARK}`, 'gu');
const BEFORE_MARK = new RegExp(` ([;!?])${AFTER_A_MARK}`, 'gu');
const BEFORE_UNIT = /(\d) (?=(?:%|[KMG]?o|min|h|ms|s)(?![\p{L}\p{N}'’]))/gu;

/** The spaces of a French sentence that must not end a line, made so. */
export function frenchSpaces(text: string): string {
  return text
    .replace(BEFORE_COLON, '\u00a0:')
    .replace(BEFORE_MARK, '\u202f$1')
    .replace(BEFORE_UNIT, '$1\u00a0')
    .replace(/« /g, '«\u00a0')
    .replace(/ »/g, '\u00a0»');
}

/** Whether a locale is a French one. */
const isFrench = (locale: string): boolean => /^fr\b/i.test(locale);

/**
 * A label and the colon that brings its figure, as the interface language
 * writes the two: "Processed:", "Traités :". Every page that puts a figure
 * after a label takes the colon from here.
 */
export function withColon(label: string, locale: string = uiLocale()): string {
  return `${label}${isFrench(locale) ? '\u00a0' : ''}:`;
}

/** The colon, and the space after it, that follow a name set in an element of its own. */
export function colon(locale: string = uiLocale()): string {
  return `${withColon('', locale)} `;
}

/** The semicolon, and the space around it, between two clauses or two items that hold commas. */
export function semicolon(locale: string = uiLocale()): string {
  return `${isFrench(locale) ? '\u202f' : ''}; `;
}

/** The post-processor that writes one mark where a value and its text each bring theirs. */
export const oneStop: PostProcessorModule = {
  type: 'postProcessor',
  name: 'oneStop',
  // `returnObjects` hands a list of texts over, each already punctuated.
  process: (value, _key, options) =>
    typeof value === 'string' ? settleStops(value, options) : value,
};

/** The post-processor that gives a French text its no-break spaces. */
export const noBreakSpaces: PostProcessorModule = {
  type: 'postProcessor',
  name: 'noBreakSpaces',
  process: (value) =>
    typeof value === 'string' && isFrench(uiLocale()) ? frenchSpaces(value) : value,
};
