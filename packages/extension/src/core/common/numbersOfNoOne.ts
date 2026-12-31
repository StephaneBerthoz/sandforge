/**
 * The phone numbers nobody has that a Sync and a Frozen dataset write, one for
 * each number they read: `+34 3` and eleven digits. Spain gives no number that
 * opens with a 3, and none of more than nine digits: one of these rings nobody,
 * and is taken for no one's.
 *
 * The range France keeps for fiction holds ten thousand numbers. Drawn from
 * it, one for each number read whatever the others are, 12,000 people had 6,971
 * numbers, and the duplicate rules of the target met two strangers as one. A
 * hundred billion are enough for each number to have its own, by a permutation
 * of them keyed with the salt: nothing is kept of what was given, so the order
 * of the records changes nothing, nor how many of them come.
 */

import { createHmac } from 'node:crypto';

/** What each opens with: the country code of Spain, and a first digit it gives no one. */
const PREFIX = '343';

/** How many digits follow it. */
const DIGITS = 11;

/** How the digits are cut in two halves, each redrawn by the other in turn. */
const LEFT = 5;

/** The times a half is redrawn: every digit of what comes out depends on every digit read. */
const ROUNDS = 8;

/** One, however it is spaced: its country code is always written, after a plus or the prefix that dials abroad. */
const WRITTEN = /^\s*(?:\+|00)[\s.()/-]*3[\s.()/-]*4[\s.()/-]*3(?:[\s.()/-]*\d){11}\s*$/;

/** Whether a value is one of the numbers nobody has written in place of someone's. */
export function isNumberOfNoOne(value: string): boolean {
  return WRITTEN.test(value);
}

/**
 * The number nobody has that stands for one read, `+343` and eleven digits: the
 * same under the same key, and never one for two numbers of eleven digits or
 * fewer.
 *
 * @param national - The digits of the number read (`nationalNumberOf`); a
 *   longer run of digits, or any other text, is drawn from its digest.
 */
export function numberOfNoOne(national: string, key: string): string {
  const drawn = (of: string, digits: number): number =>
    Number(createHmac('sha256', key).update(of).digest().readBigUInt64BE() % 10n ** BigInt(digits));
  const known = /^\d{1,11}$/.test(national)
    ? national.padStart(DIGITS, '0')
    : String(drawn(`number of no one|${national}`, DIGITS)).padStart(DIGITS, '0');
  let left = known.slice(0, LEFT);
  let right = known.slice(LEFT);
  for (let round = 0; round < ROUNDS; round++) {
    const wide = left.length;
    const redrawn = (Number(left) + drawn(`number of no one|${round}|${right}`, wide)) % 10 ** wide;
    [left, right] = [right, String(redrawn).padStart(wide, '0')];
  }
  return `+${PREFIX}${left}${right}`;
}

/**
 * The number of the range France keeps for fiction, `+33 6 39 98 XX XX`, that
 * stands for one of them where the org refuses it or the field is too short: no
 * one's either, and one of ten thousand, so that two may meet there.
 */
export function inTheRangeOfFiction(numberOfNoOne: string): string {
  return `+3363998${numberOfNoOne.replace(/\D/g, '').slice(-4)}`;
}

/** One within the field: whole, else as {@link inTheRangeOfFiction} writes it, else nothing. */
export function numberWithin(numberOfNoOne: string, maxLength: number | undefined): string {
  if (maxLength === undefined || numberOfNoOne.length <= maxLength) return numberOfNoOne;
  const fictional = inTheRangeOfFiction(numberOfNoOne);
  if (fictional.length <= maxLength) return fictional;
  const national = `0${fictional.slice(3)}`;
  return national.length <= maxLength ? national : '';
}
