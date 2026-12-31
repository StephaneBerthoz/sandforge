import { describe, expect, it } from 'vitest';
import { isAPatronymic, lastNamesPast, type WordsBetween } from './namesBetween.js';

/** A text as its words are read, spaces, hyphens and what is no join between them. */
function wordsOf(plain: string): WordsBetween {
  const matches = [...plain.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
  const starts = matches.map(({ index }) => index);
  const ends = matches.map(({ index, 0: word }) => index + word.length);
  const isCapital = (at: number): boolean => /^\p{Lu}/u.test(matches[at]![0]);
  return {
    words: matches.map(([word]) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()),
    plain,
    starts,
    ends,
    joinAfter: (at) => {
      const between = plain.slice(ends[at], starts[at + 1]);
      if (at < 0 || at + 1 >= matches.length) return undefined;
      return /^\.?\s+$/.test(between) ? 'space' : between === '-' ? 'hyphen' : undefined;
    },
    isCapital,
    isInitial: isCapital,
  };
}

/** The words a last name may start at, past the first one of a text, and what what is before each says. */
const past = (text: string): string[] => {
  const read = wordsOf(text);
  return lastNamesPast(read, 1).map(({ last, says }) => `${read.words[last]}: ${says}`);
};

describe('lastNamesPast', () => {
  it.each([
    ['Robert "Bob" Kesselring', ['kesselring: always']],
    ['Robert (Thomas) Kesselring', ['kesselring: always']],
    ['Robert "the old man" Kesselring', ['kesselring: of names']],
    ['Robert J. Kesselring', ['kesselring: always']],
    ['Robert Thomas Kesselring', ['kesselring: always']],
    ['Robert Thomas J. Kesselring', ['j: always', 'kesselring: always']],
    ['Robert van der Kesselring', ['der: of names', 'kesselring: of names']],
    ['Robert Hahn-Kesselring', ['kesselring: of names']],
    ['Robert Quorvath Kesselring', ['kesselring: of names']],
    ['ROBERT QUORVATH KESSELRING', ['kesselring: never']],
    ['Robert Order Kesselring', ['kesselring: never']],
  ])('goes past %s', (text, expected) => {
    expect(past(text)).toEqual(expect.arrayContaining(expected));
  });

  it.each([
    'Robert',
    'Robert Kesselring',
    'Robert et Kesselring',
    'Robert called Kesselring',
    'Robert, Thomas Kesselring',
    'Robert\nThomas Kesselring',
    'Robert "Bob, Kesselring',
  ])('goes past nothing in %s', (text) => {
    expect(past(text)).toEqual([]);
  });

  it.each([
    ['Robert (order 4417) Kesselring', '(order 4417)'],
    ['Robert "4417" Kesselring', '"4417"'],
    ['Robert (client) Kesselring', '(client)'],
    ['Robert (Absent) Kesselring', '(Absent)'],
    [
      'Robert (seen on Monday, then again on Friday) Kesselring',
      '(seen on Monday, then again on Friday)',
    ],
    ['Robert John (client) Kesselring', '(client)'],
  ])('says what is to stay between the two in %s', (text, stays) => {
    const read = wordsOf(text);
    const { last, kept } = lastNamesPast(read, 1).at(-1)!;
    expect(read.words[last]).toBe('kesselring');
    expect(kept).toBeDefined();
    const [from, to] = [read.starts[kept!.from]!, read.ends[kept!.to - 1]!];
    expect(text.slice(from - 1, to + 1)).toBe(stays);
  });

  it.each(['Robert (Bob) Kesselring', 'Robert "the old man" Kesselring', 'Robert J. Kesselring'])(
    'and nothing of it is in %s',
    (text) => {
      expect(lastNamesPast(wordsOf(text), 1).map(({ kept }) => kept)).toEqual([undefined]);
    },
  );

  it('reads no further than a note goes', () => {
    expect(past(`Robert (${'word '.repeat(5_000)}) Kesselring`)).toEqual([]);
  });

  it('goes no further than three parts, whatever the text', () => {
    const text = 'Thomas '.repeat(5_000);
    expect(past(text)).toHaveLength(3);
  });
});

describe('isAPatronymic', () => {
  it('knows the ends of the name of a father, and no last name in -ov', () => {
    for (const word of ['иванович', 'сергеевич', 'ильич', 'андреевна', 'никитична', 'іванівна']) {
      expect(isAPatronymic(word), word).toBe(true);
    }
    for (const word of ['зуев', 'ключ', 'иванов', 'москвич', 'дочь', 'martin']) {
      expect(isAPatronymic(word), word).toBe(false);
    }
  });
});
