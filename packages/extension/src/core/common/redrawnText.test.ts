import { describe, expect, it } from 'vitest';

import { holdsLetterOrDigit, readsAs, redrawn } from './redrawnText.js';

/** Bytes that go through every value, so that every letter of a run is met. */
function counting(from = 0): () => number {
  let at = from;
  return () => (at += 7) % 256;
}

describe('redrawn', () => {
  it.each<[string, string, RegExp]>([
    ['Cyrillic', 'Юлия Ёлкина', /^[А-Я][а-я]{3} [А-Я][а-я]{5}$/],
    ['Greek', 'Νίκος Παππάς', /^[Α-Ρ][α-ρ]{4} [Α-Ρ][α-ρ]{5}$/],
    ['Armenian', 'Անի Պետրոսյան', /^[Ա-Ֆ][ա-ֆ]{2} [Ա-Ֆ][ա-ֆ]{8}$/],
    ['Georgian', 'ნინო', /^[ა-ჰ]{4}$/],
    ['Hebrew', '\u05d3\u05d5\u05d3', /^[\u05d0-\u05ea]{3}$/],
    ['Arabic', '\u0639\u0644\u064a', /^[\u0627-\u063a]{3}$/],
    ['Devanagari', 'राम', /^[क-ह]{2}$/],
    ['Thai', 'สมชาย', /^[ก-ฮ]{5}$/],
    ['Katakana', 'マリー', /^[ア-ン]{3}$/],
    ['Hiragana', 'さくら', /^[あ-ん]{3}$/],
    ['Han', '山田太郎', /^\p{Script=Han}{4}$/u],
    ['Hangul', '김철수', /^\p{Script=Hangul}{3}$/u],
  ])('writes a letter of %s as another of it, in the same case', (_, value, shape) => {
    for (let from = 0; from < 64; from++) expect(redrawn(value, counting(from))).toMatch(shape);
  });

  it.each<[string, string, RegExp]>([
    ['an accented letter', 'Zoé Güneş Łódź', /^[A-Z][a-z]{2} [A-Z][a-z]{4} [A-Z][a-z]{3}$/],
    ['a letter of no plain run', 'አበበ', /^[a-z]{3}$/],
    ['a letter in bold', '\u{1d4e9}\u{1d4f8}\u{1d4ee}', /^[A-Z][a-z]{2}$/],
  ])('writes %s in A to Z', (_, value, shape) => {
    expect(redrawn(value, counting())).toMatch(shape);
  });

  it('takes an accent, a vowel or a voicing mark with the letter that carries it', () => {
    expect(redrawn('Zoe\u0301', counting())).toMatch(/^[A-Z][a-z]{2}$/);
    // The two voiced letters of a half-width name, and a joiner before its mark.
    expect(redrawn('\uff8a\uff9e\uff8a\uff9e', counting())).toMatch(/^[ア-ン]{2}$/);
    expect(redrawn('\u09b0\u200d\u09cd\u09af\u09be', counting())).toMatch(/^[a-z]{2}$/);
    // A Korean name as a Mac writes it in a file's name, each syllable in its parts.
    expect(redrawn('김철수'.normalize('NFD'), counting())).toMatch(/^\p{Script=Hangul}{3}$/u);
  });

  it('writes a digit as another of its script, and any other number as one from 0 to 9', () => {
    expect(redrawn('\u0660\u0666\u0661\u0662', counting())).toMatch(/^[\u0660-\u0669]{4}$/);
    expect(redrawn('\uff11\uff10\uff12', counting())).toMatch(/^[\uff10-\uff19]{3}$/);
    expect(redrawn('Ⅳ ½ ②', counting())).toMatch(/^\d \d \d$/);
  });

  it('finds the ten digits of every script by the first of them', () => {
    for (let code = 0; code <= 0x1ffff; code++) {
      const digit = String.fromCodePoint(code);
      if (!/^\p{Nd}$/u.test(digit)) continue;
      for (let byte = 0; byte < 10; byte++) {
        expect(redrawn(digit, () => byte)).toMatch(/^\p{Nd}$/u);
      }
    }
  });

  it('keeps what is no letter and no digit, and cuts no character in two', () => {
    expect(redrawn('— 🎉 / …', counting())).toBe('— 🎉 / …');
    expect(redrawn('Юля 🎉', counting())).toMatch(/^[А-Я][а-я]{2} 🎉$/);
    const rare = redrawn('𠮷野', counting());
    expect(rare).toMatch(/^\p{Script=Han}{2}$/u);
    expect(rare.isWellFormed()).toBe(true);
  });

  it('never writes more than it read', () => {
    const longer: string[] = [];
    for (let code = 0x20; code <= 0x2ffff; code++) {
      const read = String.fromCodePoint(code);
      if (redrawn(read, () => code % 256).length > read.length) longer.push(code.toString(16));
    }
    expect(longer).toEqual([]);
  });
});

describe('holdsLetterOrDigit', () => {
  it('knows the letters and the digits of any script', () => {
    for (const value of ['a', '7', 'Ю', '山', '\u0639', '\u0663', '— é']) {
      expect(holdsLetterOrDigit(value), value).toBe(true);
    }
    for (const value of ['', ' ', '—', '🎉', '+/-']) {
      expect(holdsLetterOrDigit(value), value).toBe(false);
    }
  });
});

describe('readsAs', () => {
  it('takes a name without its accents, in another case or another width, for the name', () => {
    expect(readsAs('Zoe', 'ZOÉ')).toBe(true);
    expect(readsAs('\uff17', '7')).toBe(true);
    expect(readsAs('か', 'が')).toBe(true);
    expect(readsAs('Zoe', 'Zoa')).toBe(false);
    expect(readsAs('Юля', 'Юла')).toBe(false);
  });
});
