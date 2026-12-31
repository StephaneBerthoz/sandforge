import { describe, expect, it } from 'vitest';
import { lettersTypedBy, plainLetters, withoutPoints } from './lettersFolded.js';
import { WordsAsWritten, withoutAccents } from './wordsAsWritten.js';

/** The lower case letters of a block, without the accents Unicode takes off. */
const lettersOf = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, at) => String.fromCodePoint(from + at))
    .filter((letter) => /\p{L}/u.test(letter))
    .map((letter) => letter.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''));

describe('plainLetters', () => {
  it('leaves no letter of Latin-1 nor of Latin Extended-A that a plain keyboard has not', () => {
    for (const letter of [...lettersOf(0xc0, 0xff), ...lettersOf(0x100, 0x17f)]) {
      expect(plainLetters(letter, true), letter).toMatch(/^[a-z]+$/);
    }
  });

  it('writes them as a passport does', () => {
    expect(plainLetters('ı ð þ ħ ĳ ŋ ŧ ſ ə', true)).toBe('i d th h ij n t s e');
    expect(plainLetters('ß œ æ ø ł đ', true)).toBe('ss oe ae o l d');
  });

  it('reads the first alone for the rules someone wrote', () => {
    expect(plainLetters('ß œ æ ø ł đ', false)).toBe('ss oe ae o l d');
    expect(plainLetters('ı ð þ', false)).toBe('ı ð þ');
  });

  it('leaves the letters of other alphabets', () => {
    expect(plainLetters('зуев παπαδόπουλος كهن 佐藤', true)).toBe('зуев παπαδόπουλος كهن 佐藤');
  });
});

describe('lettersTypedBy', () => {
  it('gives the letters an initial may be written with', () => {
    expect(lettersTypedBy('l')).toEqual(expect.arrayContaining(['l', 'ł', 'ŀ']));
    expect(lettersTypedBy('t')).toContain('þ');
    expect(lettersTypedBy('з')).toEqual(['з']);
  });
});

describe('a value of the record with such a letter', () => {
  const foundIn = (value: string, text: string, everyLetter: boolean): string[] => {
    const words = new WordsAsWritten(value, false, everyLetter);
    return words.mayStandIn(withoutAccents(text, everyLetter))
      ? [...words.in(text)].map(({ found }) => found)
      : [];
  };

  it.each([
    ['Yıldırım', 'AYLIN YILDIRIM aradı', 'YILDIRIM'],
    ['Yıldırım', 'Aylin Yildirim called', 'Yildirim'],
    ['Işıl Ağaoğlu', 'isil agaoglu', 'isil agaoglu'],
    ['İbrahim', 'IBRAHIM aradı', 'IBRAHIM'],
    ['Þórsdóttir', 'Mrs Thorsdottir', 'Thorsdottir'],
    ['Thor Vasey', 'Þór Vasey called', 'Þór Vasey'],
    ['Ħaż-Żabbar', 'HAZ ZABBAR', 'HAZ ZABBAR'],
  ])('%s is found as it is typed: %s', (value, text, expected) => {
    expect(foundIn(value, text, true)).toEqual([expected]);
  });

  it('is found by its own letters alone for the rules someone wrote', () => {
    expect(foundIn('Yıldırım', 'Aylin Yildirim, YILDIRIM', false)).toEqual([]);
    expect(foundIn('Yıldırım', 'Aylin Yıldırım', false)).toEqual(['Yıldırım']);
    expect(foundIn('Þórsdóttir', 'Mrs Thorsdottir', false)).toEqual([]);
  });
});

describe('withoutPoints', () => {
  it('takes the points and the vowels off a text of Hebrew or of Arabic', () => {
    expect(withoutPoints('יָעֵל כֹּהֵן')).toBe('יעל כהן');
    expect(withoutPoints('مُحَمَّد الخَطيب')).toBe('محمد الخطيب');
    expect(withoutPoints('محـــمد')).toBe('محمد');
    expect(withoutPoints('أحمد إيمان آمال فاطمة منى')).toBe('احمد ايمان امال فاطمه مني');
  });

  it('leaves what joins two words, and the letters of any other language', () => {
    for (const text of ['בן־דוד', 'がく', 'मोहन', 'Élodie', 'мой']) {
      expect(withoutPoints(text.normalize('NFD'))).toBe(text.normalize('NFD'));
    }
  });
});
