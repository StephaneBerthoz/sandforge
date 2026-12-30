/**
 * A text with each of its letters and digits drawn again, whatever the script
 * it is written in, and what separates them kept.
 *
 * Read as A to Z and 0 to 9 alone, a letter was none in most of the world: a
 * name in Cyrillic, in Chinese or in Arabic went into the copy whole, and the
 * accented letters of a French one stayed where they were.
 */

/** The first and the last code point of a run that holds letters alone. */
type Run = readonly [first: number, last: number];

/** The letters a script is redrawn with, its capitals apart where it has some. */
interface Alphabet {
  /** Whether a text opens with a letter of it: an accent after it is of several scripts. */
  script: RegExp;
  letters: Run;
  capitals?: Run;
}

/**
 * The scripts redrawn in their own letters: those with a run of code points
 * that are all letters. The Latin ones, and those with no such run here, are
 * redrawn in A to Z. Katakana stands before Hiragana for the mark of a long
 * vowel, which both hold.
 */
const ALPHABETS: readonly Alphabet[] = [
  {
    script: /^\p{Script_Extensions=Cyrillic}/u,
    letters: [0x0430, 0x044f],
    capitals: [0x0410, 0x042f],
  },
  // Up to rho: no capital stands where the final sigma is.
  {
    script: /^\p{Script_Extensions=Greek}/u,
    letters: [0x03b1, 0x03c1],
    capitals: [0x0391, 0x03a1],
  },
  {
    script: /^\p{Script_Extensions=Armenian}/u,
    letters: [0x0561, 0x0586],
    capitals: [0x0531, 0x0556],
  },
  {
    script: /^\p{Script_Extensions=Georgian}/u,
    letters: [0x10d0, 0x10f0],
    capitals: [0x1c90, 0x1cb0],
  },
  { script: /^\p{Script_Extensions=Hebrew}/u, letters: [0x05d0, 0x05ea] },
  { script: /^\p{Script_Extensions=Arabic}/u, letters: [0x0627, 0x063a] },
  { script: /^\p{Script_Extensions=Devanagari}/u, letters: [0x0915, 0x0939] },
  { script: /^\p{Script_Extensions=Thai}/u, letters: [0x0e01, 0x0e2e] },
  { script: /^\p{Script_Extensions=Katakana}/u, letters: [0x30a2, 0x30f3] },
  { script: /^\p{Script_Extensions=Hiragana}/u, letters: [0x3042, 0x3093] },
  { script: /^\p{Script_Extensions=Han}/u, letters: [0x4e00, 0x9fa5] },
  { script: /^\p{Script_Extensions=Hangul}/u, letters: [0xac00, 0xd7a3] },
];

/** A to Z. */
const LATIN: Omit<Alphabet, 'script'> = { letters: [0x61, 0x7a], capitals: [0x41, 0x5a] };

/**
 * A letter or a digit with the marks it carries: an accent typed apart, the
 * vowel of a Hindi or a Thai letter, the voicing of a half-width kana, and the
 * joiner a mark may stand behind. A Korean syllable written in its two or
 * three parts, as a Mac names a file, is one letter.
 */
const LETTER_OR_DIGIT =
  /(?:[\u1100-\u115F][\u1160-\u11A7][\u11A8-\u11FF]?|[\p{L}\p{N}])(?:\u200D?[\p{M}\uFF9E\uFF9F])*/gu;

/** The digits of the script `digit` is one of, zero first: each script's ten stand side by side. */
function digitsBeside(digit: number): Run {
  let zero = digit;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
  return [zero, zero + 9];
}

/** What a letter or a digit is redrawn from. */
function runOf(character: string): Run {
  if (/^\p{Nd}/u.test(character)) return digitsBeside(character.codePointAt(0) ?? 0x30);
  // A Roman numeral, a half, a circled number: no script writes it in ten digits.
  if (/^\p{N}/u.test(character)) return [0x30, 0x39];
  const { letters, capitals } = ALPHABETS.find(({ script }) => script.test(character)) ?? LATIN;
  return capitals && /^[\p{Lu}\p{Lt}]/u.test(character) ? capitals : letters;
}

/** Whether a text holds a letter or a digit, of any script: one that holds none has nothing to redraw. */
export function holdsLetterOrDigit(value: string): boolean {
  return /[\p{L}\p{N}]/u.test(value);
}

/**
 * `value` with each letter and each digit drawn again: a letter for a letter,
 * of its case and of its script, or from A to Z where the script has no plain
 * run of letters; a digit for a digit; the rest as it is. An accent goes with
 * the letter that carries it. Never longer than `value`, and no character of
 * two halves is cut.
 *
 * @param byte - The next byte of what it is drawn with: one for each letter
 *   and digit, two for one of a script of more than 256 letters.
 */
export function redrawn(value: string, byte: () => number): string {
  return value.replace(LETTER_OR_DIGIT, (character) => {
    const [first, last] = runOf(character);
    const many = last - first + 1;
    const drawn = many > 256 ? byte() * 256 + byte() : byte();
    return String.fromCodePoint(first + (drawn % many));
  });
}

/**
 * Whether two texts read as one: the same letters and digits, whatever their
 * accents, their case and their width. A name that only lost its accent is the
 * name still.
 */
export function readsAs(a: string, b: string): boolean {
  const bare = (text: string): string =>
    text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  return bare(a) === bare(b);
}
