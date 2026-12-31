/**
 * The letters that hold no accent to take off, and what people type for them:
 * "Yıldırım" is written "Yildirim" by whoever has no Turkish keyboard, and in
 * capitals by everyone, "Guðrún Þórsdóttir" is "Gudrun Thorsdottir" on a
 * passport. Unicode takes an "é" apart, an "e" and its accent, and none of
 * these: compared letter for letter, the two are two names.
 *
 * Pure: a text in lower case in, the same in the letters of a plain keyboard out.
 */

/** Those every text is read for. */
const LETTERS: Readonly<Record<string, string>> = {
  ß: 'ss',
  œ: 'oe',
  æ: 'ae',
  ø: 'o',
  ł: 'l',
  đ: 'd',
};

/**
 * The others, as passports write them (ICAO 9303), then those of the
 * languages of Africa and of the Caucasus, by the letter each is made on.
 */
const OTHERS: Readonly<Record<string, string>> = {
  ı: 'i',
  ð: 'd',
  þ: 'th',
  ħ: 'h',
  ĳ: 'ij',
  ĸ: 'q',
  ŀ: 'l',
  ŉ: 'n',
  ŋ: 'n',
  ŧ: 't',
  ſ: 's',
  ə: 'e',
  ǝ: 'e',
  ɛ: 'e',
  ɔ: 'o',
  ƀ: 'b',
  ɓ: 'b',
  ƈ: 'c',
  ɖ: 'd',
  ɗ: 'd',
  ƒ: 'f',
  ǥ: 'g',
  ɠ: 'g',
  ɣ: 'g',
  ɨ: 'i',
  ɩ: 'i',
  ƙ: 'k',
  ƚ: 'l',
  ɲ: 'n',
  ƥ: 'p',
  ƭ: 't',
  ʈ: 't',
  ʉ: 'u',
  ʊ: 'u',
  ʋ: 'v',
  ƴ: 'y',
  ƶ: 'z',
  ʒ: 'z',
  ґ: 'г',
};

const ANY: Readonly<Record<string, string>> = { ...LETTERS, ...OTHERS };
const ANY_LETTER = new RegExp(`[${Object.keys(ANY).join('')}]`, 'gu');
const USUAL_LETTER = new RegExp(`[${Object.keys(LETTERS).join('')}]`, 'gu');

/** Each of these letters. */
export const LETTERS_FOLDED: readonly string[] = Object.keys(ANY);

/** The letters one of them is typed as two: "œ" as "oe", "þ" as "th". */
export const LETTERS_FOR_ONE: ReadonlyMap<string, string> = new Map(
  Object.entries(ANY).flatMap(([letter, typed]) => (typed.length > 1 ? [[typed, letter]] : [])),
);

const TYPED_BY = new Map(
  [...'abcdefghijklmnopqrstuvwxyz'].map((typed) => [
    typed,
    [typed, ...LETTERS_FOLDED.filter((letter) => ANY[letter].startsWith(typed))],
  ]),
);

/** A letter of a plain keyboard, and each of these letters whose first one typed it is: "l", then "ł". */
export const lettersTypedBy = (typed: string): readonly string[] => TYPED_BY.get(typed) ?? [typed];

/**
 * A text in lower case and without its accents, each of these letters as it
 * is typed.
 *
 * @param everyLetter - Whether all of them are, as in a run that anonymizes
 *   everything; the rules someone wrote read the first alone.
 */
export const plainLetters = (text: string, everyLetter: boolean): string =>
  text.replace(everyLetter ? ANY_LETTER : USUAL_LETTER, (letter) => ANY[letter]);
