/**
 * The numbers of a text that prove whose they are: a bank account whose check
 * digits hold or that its word names (`bankAccounts.ts`), a card number that passes Luhn and is written as one, a French social
 * security number whose key holds or in its own groups, a US one, one the word
 * before it names, of an identity card or a passport too (`namedNumbers.ts`), a phone after its country code or in the
 * groups a country dials it by.
 *
 * What a tag cuts is read by them, "carte <b>4111</b> 1111 1111 1111": read by
 * the shape of its digits alone, an amount in a rich text, "12 <i>500</i>
 * 000", or two counts side by side made a phone.
 *
 * Pure: a text in, where its numbers stand out.
 */

import { bankAccountsIn } from './bankAccounts.js';
import { cardNumbersIn } from './cardNumbersInText.js';
import { namedNumbersIn } from './namedNumbers.js';
import { nationalPhonesIn } from './nationalPhones.js';
import { matchesIn } from './textReading.js';
import { withPlainSeparators } from './textRedaction.js';

/** A number of a text that proves what it is. */
export interface ProvenNumber {
  start: number;
  end: number;
  kind: 'iban' | 'account' | 'card' | 'ssn' | 'identity' | 'phone';
}

/**
 * A French social security number of fifteen characters, its key included,
 * with or without spaces: sex, year, month, department — Corsica's 2A and 2B
 * among them —, town, order, key.
 */
const NIR_WITH_KEY =
  /(?<![\p{L}\p{N}])[1-478] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}(?![\p{L}\p{N}])/gu;

/** The same without its key, in the groups no other number is written by: "1 85 05 78 006 084". */
const NIR_IN_ITS_GROUPS =
  /(?<![\p{L}\p{N}]|\d )[1-478] \d{2} (?:0[1-9]|1[0-2]|[2-9]\d) (?:\d{2}|2[AB]) \d{3} \d{3}(?: \d{2})?(?![\p{L}\p{N}]| \d)/gu;

/** A US social security number as it is written. */
const US_SSN = /(?<![\p{L}\p{N}.-])\d{3}-\d{2}-\d{4}(?![\p{L}\p{N}]|[.-]\d)/gu;

/** A number after its country code, of eight digits or more. */
const AFTER_A_COUNTRY = /(?<![\p{L}\p{N}+])\+ ?\d(?:[ ./()-]{0,3}\d){7,14}(?![\p{L}\p{N}])/gu;

/** Whether a French social security number's key is the one its first thirteen characters give. */
function nirKeyHolds(written: string): boolean {
  const nir = written.replace(/ /g, '');
  // Corsica's departments count as 19 and 18 for the key.
  const body = nir.slice(0, 13).replace('2A', '19').replace('2B', '18');
  return 97 - Number(BigInt(body) % 97n) === Number(nir.slice(13));
}

/**
 * Where a text holds a French social security number whose key holds.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 */
export const nirsWithTheirKey = (text: string): Array<[start: number, end: number]> =>
  Array.from(matchesIn(text, NIR_WITH_KEY))
    .filter(([nir]) => nirKeyHolds(nir))
    .map(({ 0: nir, index }) => [index, index + nir.length]);

/** Of some numbers, those that start first and are the longest, none over another. */
function noneOverAnother(numbers: readonly ProvenNumber[]): ProvenNumber[] {
  let at = 0;
  return [...numbers]
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .filter(({ start, end }) => {
      if (start < at) return false;
      at = end;
      return true;
    });
}

/**
 * The numbers of a text that prove what they are, none over another. A phone
 * is read beside those a key or its groups tell: a country code took the first
 * digits of the card after it, "+33 7 11 22 33 44 4111 1111 1111 1111".
 */
export function provenNumbersIn(written: string): ProvenNumber[] {
  if (!/\d/.test(written)) return [];
  const text = withPlainSeparators(written);
  const accounts = bankAccountsIn(text);
  const nirs = nirsWithTheirKey(text);
  const named = namedNumbersIn(text);
  const of = (read: string, pattern: RegExp): Array<[number, number]> =>
    Array.from(matchesIn(read, pattern), ({ 0: found, index }) => [index, index + found.length]);
  const as =
    (kind: ProvenNumber['kind']) =>
    ([start, end]: readonly [number, number]): ProvenNumber => ({ start, end, kind });
  const told = noneOverAnother([
    ...accounts,
    ...named,
    ...cardNumbersIn(text, [
      ...nirs,
      ...[...accounts, ...named].map(({ start, end }): [number, number] => [start, end]),
    ]).map(as('card')),
    ...[...nirs, ...of(text, NIR_IN_ITS_GROUPS), ...of(text, US_SSN)].map(as('ssn')),
  ]);
  let rest = '';
  for (const { start, end } of told) {
    rest += text.slice(rest.length, start) + '|'.repeat(end - start);
  }
  rest += text.slice(rest.length);
  return noneOverAnother([
    ...told,
    ...of(rest, AFTER_A_COUNTRY).map(as('phone')),
    ...nationalPhonesIn(rest).map(({ start, end }) => as('phone')([start, end])),
  ]);
}
