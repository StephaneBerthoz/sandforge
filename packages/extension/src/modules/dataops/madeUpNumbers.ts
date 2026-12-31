/**
 * The numbers written in place of a person's in a field of numbers, one its
 * name says it holds (`personalNumberOf`): a mobile typed in a Number field,
 * a social security, passport or card number.
 *
 * No method writes one: a mask, a digest or a token is a text, which the org
 * refuses in a number. Left to them, such a field was copied as read where
 * its name was not one the detector reads in a number, and emptied where it
 * was.
 */

import { personalNumberOf, type PersonalNumberKind } from '@sandforge/shared';

import { isNumberOfNoOne } from '../../core/common/numbersOfNoOne.js';

/**
 * The first of the numbers kept for fiction, +33 6 39 98 00 00, with its
 * country code and without it: a number holds no leading 0.
 */
const FICTION = { international: 33_639_980_000, national: 639_980_000 };

/** How many numbers the range holds. */
const FICTIONAL_NUMBERS = 10_000n;

/** The digits of a number of the range with its country code, and without it. */
const DIGITS = { international: 11, national: 9 };

/** The most digits a number field takes. */
const MOST_DIGITS_OF_A_FIELD = 18;

/**
 * From how many digits a number opens with an 8 at the most: past
 * 9 007 199 254 740 991 whole numbers are no longer told apart one by one,
 * and one rounded up to the next power of ten would not fit the field.
 */
const ROUNDED_FROM = 16;

/**
 * The number written in place of a person's.
 *
 * In place of a phone number, one of the range kept for fiction, as any other
 * may ring someone: with its country code where the number held had one and
 * the field takes it, without it otherwise. In place of any other, as many
 * digits redrawn, of those the field takes.
 *
 * @param kind - What the number is.
 * @param held - The number held.
 * @param room - The digits the field takes before its decimals; undefined
 *   where the describe does not say: those of the number held fit.
 * @param drawn - 64 bits drawn from the number held and the run's key.
 * @returns Null where no number of the range fits the field.
 */
export function numberInPlaceOf(
  kind: PersonalNumberKind,
  held: number,
  room: number | undefined,
  drawn: bigint,
): number | null {
  const digits = digitsOf(held);
  const most = Math.min(room ?? digits, MOST_DIGITS_OF_A_FIELD);
  if (kind !== 'phone') return ofDigits(Math.min(digits, most), drawn);
  const last = Number(drawn % FICTIONAL_NUMBERS);
  if (digits > DIGITS.national && most >= DIGITS.international) return FICTION.international + last;
  return most >= DIGITS.national ? FICTION.national + last : null;
}

/** A phone number a field of numbers holds, as a text writes it whole: past ten digits, its country code is in it. */
export function phoneAsTyped(held: number): string {
  const digits = BigInt(Math.trunc(Math.abs(held))).toString();
  return digits.length > PHONE_AT_HOME ? `+${digits}` : digits;
}

/** The most digits a phone number has without its country code. */
const PHONE_AT_HOME = 10;

/**
 * The number a run made up for a phone, as a field of numbers holds it: one no
 * country gives whole where the field takes its fourteen digits, and otherwise
 * the one of the range kept for fiction that ends as it does.
 *
 * @param made - The run's, `+3363998XXXX` or one no country gives, in any layout.
 */
export function phoneInPlaceOf(
  held: number,
  room: number | undefined,
  made: string,
): number | null {
  const digits = made.replace(/\D/g, '');
  const most = Math.min(room ?? digitsOf(held), MOST_DIGITS_OF_A_FIELD);
  if (isNumberOfNoOne(made) && most >= digits.length) return Number(digits);
  return numberInPlaceOf('phone', held, room, BigInt(digits.slice(-4)));
}

/**
 * Whether a phone number held as a number is one a run wrote, which rings
 * nobody: one kept for fiction, or one no country gives.
 */
export function isKeptForFiction(held: number): boolean {
  return (
    isNumberOfNoOne(`+${held}`) ||
    Object.values(FICTION).some(
      (first) => held >= first && held < first + Number(FICTIONAL_NUMBERS),
    )
  );
}

/**
 * Whether a field named for a person's number holds none of them: a 0, which
 * a run leaves as it is, and a verification must not count as left.
 */
export function holdsNobodysNumber(fieldApiName: string, held: unknown): boolean {
  return (
    (typeof held === 'number' || (typeof held === 'string' && held.trim() !== '')) &&
    Number(held) === 0 &&
    personalNumberOf(fieldApiName, 'double') !== undefined
  );
}

/** From how many digits a number typed in a text is one alone: a count or a year is anyone's. */
const TOLD_APART_FROM = 8;

/**
 * A person's number a field of numbers held, as a text of the record may say
 * it: its digits, whichever way a read gives it, `3.36E10` too. Undefined for
 * none, and for one of few digits, which any text says of something else.
 */
export function numberAsTyped(held: unknown): string | undefined {
  if (typeof held !== 'number' && typeof held !== 'string') return undefined;
  const number = Number(held);
  if (!Number.isInteger(number) || digitsOf(number) < TOLD_APART_FROM) return undefined;
  return BigInt(Math.abs(number)).toString();
}

/** The digits a number has before its decimals. */
function digitsOf(held: number): number {
  const whole = Math.trunc(Math.abs(held));
  return whole < 1 ? 1 : BigInt(whole).toString().length;
}

/** A whole number of `width` digits, drawn from 64 bits. */
function ofDigits(width: number, drawn: bigint): number {
  const least = 10n ** BigInt(width - 1);
  return Number(least + (drawn % ((width >= ROUNDED_FROM ? 8n : 9n) * least)));
}
