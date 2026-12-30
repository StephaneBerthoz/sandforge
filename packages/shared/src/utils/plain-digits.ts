/**
 * The digits of every script read by their value: an Arabic, a Persian, a
 * Hindi or a full-width digit as the one from 0 to 9 it writes.
 *
 * What tells a phone number from an amount, a date or a code — how many digits
 * it has, how they are grouped, the zero it starts with — holds whatever the
 * script they are typed in. So a text is read with its digits written 0 to 9,
 * and what is found in it is replaced in the text as it was typed. Searched
 * for `\d`, which is 0 to 9 alone, `٠٥٠ ١٢٣ ٤٥٦٧` was no number at all.
 */

/**
 * A decimal digit of another script than 0 to 9; and the signs a Japanese
 * keyboard types a number with, read as `+`, `-`, `.`, `/` and brackets beside
 * a digit alone: full-width ones, `（０３）１２３４－５６７８`, the long vowel mark
 * its hyphen key gives between two digits, and the minus sign one of them is
 * turned into after a full-width digit.
 */
const OTHER_DIGIT = new RegExp(
  [
    String.raw`(?![0-9])\p{Nd}`,
    String.raw`(?<=\p{Nd})[\uff08\uff09\uff0b\uff0d-\uff0f]`,
    String.raw`[\uff08\uff09\uff0b\uff0d-\uff0f](?=\p{Nd})`,
    String.raw`(?<=\p{Nd})\u30fc(?=\p{Nd})`,
    String.raw`(?<=[^\P{Nd}0-9])\u2212(?=\p{Nd})`,
  ].join('|'),
  'gu',
);

/**
 * What no text with one of them goes without: from the Arabic zero to the
 * digits of Lepcha and Ol Chiki, the long vowel mark, and from those of Vai on,
 * the halves of a digit written in two among them. A curly quote, a dash or a
 * Chinese letter is told at once from a digit.
 */
const MAY_HOLD_ONE = /[\u0660-\u1c59\u30fc\ua620-\uffff]/;

/** What a full-width sign is ahead of the sign it stands for. */
const FULL_WIDTH = 0xfee0;

/** The value of each digit or sign met, as it is written 0 to 9 and in the signs of a number. */
const valuesMet = new Map<string, string>();

/**
 * The value of a digit, or the sign another stands for. Unicode gives the ten
 * digits of a script side by side, zero first, and so are the sets that stand
 * against each other (the bold, the double-struck and the sans-serif digits of
 * mathematics).
 */
function valueOf(digit: string): string {
  const met = valuesMet.get(digit);
  if (met !== undefined) return met;
  const value = readAs(digit);
  valuesMet.set(digit, value);
  return value;
}

function readAs(digit: string): string {
  const code = digit.codePointAt(0) ?? 0;
  if (!/\p{Nd}/u.test(digit)) {
    return code > FULL_WIDTH ? String.fromCodePoint(code - FULL_WIDTH) : '-';
  }
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
  return String((code - zero) % 10);
}

/**
 * A text with its digits written 0 to 9, whatever their script; the text
 * itself when it holds none of another. One character for one but where a
 * digit takes two code units, as those of Adlam or of mathematics do: a text
 * whose places matter is read by {@link readInPlainDigits}.
 */
export function plainDigits(text: string): string {
  return MAY_HOLD_ONE.test(text) ? text.replace(OTHER_DIGIT, valueOf) : text;
}

/**
 * The same, one character for one: a digit that takes two code units stays as
 * it is.
 */
export function plainDigitsInPlace(text: string): string {
  if (!MAY_HOLD_ONE.test(text)) return text;
  return text.replace(OTHER_DIGIT, (digit) => (digit.length === 1 ? valueOf(digit) : digit));
}

/** A text read with its digits written 0 to 9. */
export interface PlainDigitsReading {
  text: string;
  /** Where a place of `text` stands in what was written: the start or the end of what is found in it. */
  at: (index: number) => number;
}

/** A text with its digits written 0 to 9, and where each of its characters stands in it. */
export function readInPlainDigits(written: string): PlainDigitsReading {
  const text = plainDigits(written);
  if (text.length === written.length) return { text, at: (index) => index };
  // The places after each digit of two code units, one character fewer before them each time.
  const shifted: number[] = [];
  for (const { index, 0: digit } of written.matchAll(OTHER_DIGIT)) {
    if (digit.length > 1) shifted.push(index - shifted.length + 1);
  }
  const at = (index: number): number => {
    let low = 0;
    let high = shifted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (shifted[middle] <= index) low = middle + 1;
      else high = middle;
    }
    return index + low;
  };
  return { text, at };
}

/**
 * A text with what a pattern finds in it replaced, its digits read 0 to 9 and
 * the rest of it left as it was typed.
 *
 * @param pattern - A global pattern, written for the digits 0 to 9.
 * @param replacement - What replaces a match, given as it reads in those
 *   digits; undefined, it stays as it was typed.
 */
export function replaceInPlainDigits(
  written: string,
  pattern: RegExp,
  replacement: (found: string) => string | undefined,
): string {
  const { text, at } = readInPlainDigits(written);
  let out = '';
  let from = 0;
  for (const { index, 0: found } of text.matchAll(pattern)) {
    const replaced = replacement(found);
    if (replaced === undefined) continue;
    out += written.slice(from, at(index)) + replaced;
    from = at(index + found.length);
  }
  return from === 0 && out === '' ? written : out + written.slice(from);
}

/** The digits of a phone number, whatever it is written with, and in whatever script: written 0 to 9. */
export function phoneDigits(value: string): string {
  return plainDigits(value).replace(/\D/g, '');
}
