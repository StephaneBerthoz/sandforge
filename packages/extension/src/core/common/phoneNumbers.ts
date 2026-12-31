/**
 * What makes two writings of a phone number one number: `01 98 76 54 32`,
 * `0198765432`, `+33 1 98 76 54 32` and `0033198765432` ring the same phone.
 * A field and a text seldom write it alike, and a run that made up a number for
 * each writing gave one person two.
 *
 * Pure, and stateless: a number is read from its own characters, never by the
 * others of a run, so that the order they come in changes nothing.
 */

import { plainDigits } from '@sandforge/shared';

/** The country codes of the ITU's plan, each the longest its first digits make. */
const COUNTRY_CODE =
  /^(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|[2-689]\d{2})(?=\d{4})/;

/** What opens a number written with its country code: a plus, or the prefix that dials abroad. */
const ABROAD = /^[^\p{L}\d]*(?:[+\uff0b]|00(?!0))/u;

/** `1` before the ten digits of a number of North America, and `8` before those of a Russian mobile. */
const TRUNK_OF_ELEVEN = /^(?:1(?=[2-9]\d{2}[2-9]\d{6}$)|8(?=9\d{9}$))/;

/**
 * The eleven digits of a number of France behind its country code with no plus
 * before it, `33198765432` as an export writes it or `33 1 98 76 54 32` as a
 * person does, their groups parted by a space. The mobile of a Brazilian area,
 * `(33) 98765-4321` or `33 9 8765-4321`, has as many: only the pairs after a 9
 * that stands alone tell it from a number of France.
 */
const OF_FRANCE = /^33(?:[1-9]\d{8}| [1-8] [\d ]+| 9(?: \d\d){4})$/;

/** A number as it is told from another, however each is written. */
export interface PhoneNumber {
  /**
   * Its digits as its own country dials them: no country code, no prefix a
   * call within the country opens with, no space nor sign; 0 to 9 whatever
   * script they are written in, and none for a value that holds none.
   */
  national: string;
  /** Its country code; absent where it is written without. */
  country?: string;
}

/**
 * A number read from its own characters.
 *
 * @param value - A number alone, as a field or a text writes it.
 */
export function phoneNumberOf(value: string): PhoneNumber {
  const read = plainDigits(value);
  const groups = read.match(/\d+/g) ?? [];
  const digits = groups.join('');
  if (ABROAD.test(read)) {
    const abroad = digits.replace(/^00/, '');
    const [country = ''] = COUNTRY_CODE.exec(abroad) ?? [];
    const national = abroad.slice(country.length).replace(/^0+/, '');
    if (national === '') return { national: abroad };
    return { national, ...(country === '' ? {} : { country }) };
  }
  if (digits.length === 11) {
    if (OF_FRANCE.test(groups.join(' '))) {
      return { national: digits.slice(2), country: '33' };
    }
    const [trunk] = TRUNK_OF_ELEVEN.exec(digits) ?? [];
    if (trunk !== undefined && (groups.length === 1 || groups[0]?.length === 1)) {
      return { national: digits.slice(1), country: trunk === '1' ? '1' : '7' };
    }
  }
  const national = digits.replace(/^0+/, '');
  return { national: national === '' ? digits : national };
}

/**
 * The digits of a number as its own country dials them ({@link PhoneNumber}).
 * Two writings of one number give the same, and so do two numbers of two
 * countries that differ by their code alone, which nothing in `0198765432`
 * could tell apart.
 */
export const nationalNumberOf = (value: string): string => phoneNumberOf(value).national;
