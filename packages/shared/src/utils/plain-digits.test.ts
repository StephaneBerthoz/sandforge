import { describe, expect, it } from 'vitest';

import {
  phoneDigits,
  plainDigits,
  plainDigitsInPlace,
  readInPlainDigits,
  replaceInPlainDigits,
} from './plain-digits.js';

/** The ten digits of scripts a phone number is typed in, and of two whose digits take two code units. */
const SCRIPTS: Readonly<Record<string, string>> = {
  'Arabic-Indic': '٠١٢٣٤٥٦٧٨٩',
  Persian: '۰۱۲۳۴۵۶۷۸۹',
  Devanagari: '०१२३४५६७८९',
  Bengali: '০১২৩৪৫৬৭৮৯',
  Thai: '๐๑๒๓๔๕๖๗๘๙',
  'full-width': '０１２３４５６７８９',
  'bold sans-serif': '𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵',
  Adlam: '𞥐𞥑𞥒𞥓𞥔𞥕𞥖𞥗𞥘𞥙',
};

describe('plainDigits', () => {
  it.each(Object.entries(SCRIPTS))('reads the ten digits of %s by their value', (_name, digits) => {
    expect(plainDigits(digits)).toBe('0123456789');
    expect(plainDigits(`a${digits}z`)).toBe('a0123456789z');
  });

  it('gives every decimal digit there is the value Unicode gives it', () => {
    // The compatibility digits decompose to the one they write; the others
    // stand in tens, the first of each of value zero.
    let run: string[] = [];
    let checked = 0;
    for (let code = 0; code <= 0x10ffff; code++) {
      const isSurrogate = code >= 0xd800 && code <= 0xdfff;
      const character = isSurrogate ? '' : String.fromCodePoint(code);
      if (/^\p{Nd}$/u.test(character)) {
        run.push(character);
        const folded = character.normalize('NFKC');
        if (/^[0-9]$/.test(folded)) expect(plainDigits(character)).toBe(folded);
        continue;
      }
      if (run.length === 0) continue;
      expect(run.length % 10, run.join('')).toBe(0);
      expect(plainDigits(run.join(''))).toBe('0123456789'.repeat(run.length / 10));
      checked += run.length;
      run = [];
    }
    expect(checked).toBeGreaterThan(600);
  });

  it('leaves what is no decimal digit: a circled number, a Roman numeral, a half, a letter', () => {
    const others = '①②③ Ⅳ ½ ² 一二三 ٪ ٫ é ש';
    expect(plainDigits(others)).toBe(others);
    expect(plainDigits('06 12 34 56 78')).toBe('06 12 34 56 78');
    expect(plainDigits('')).toBe('');
  });
});

describe('the signs of a number typed on a Japanese keyboard', () => {
  it('reads them as a number has them, beside a digit', () => {
    expect(plainDigits('（０３）１２３４－５６７８')).toBe('(03)1234-5678');
    expect(plainDigits('＋８１－９０．１２／３')).toBe('+81-90.12/3');
    expect(plainDigits('（03）1234－5678')).toBe('(03)1234-5678');
    expect(plainDigits('０９０ー１２３４ー５６７８')).toBe('090-1234-5678');
    expect(plainDigits('０９０−１２３４−５６７８')).toBe('090-1234-5678');
  });

  it('leaves them beside anything else: a word in brackets, a long vowel, a subtraction', () => {
    for (const text of ['山田（営業）', 'サーバー', 'A－B', '＋α', '1200−300', 'データ／表']) {
      expect(plainDigits(text), text).toBe(text);
    }
  });
});

describe('plainDigitsInPlace', () => {
  it('writes one character for one, and leaves a digit of two code units', () => {
    expect(plainDigitsInPlace('هاتف ٠٥٠')).toBe('هاتف 050');
    expect(plainDigitsInPlace('𝟬𝟲 ٠٦')).toBe('𝟬𝟲 06');
  });
});

describe('readInPlainDigits', () => {
  it('says where what it reads stands in what is written, past digits of two code units', () => {
    const written = 'Tel 𝟬𝟲 𝟭𝟮 then ٠٥ end';
    const { text, at } = readInPlainDigits(written);

    expect(text).toBe('Tel 06 12 then 05 end');
    const start = text.indexOf('06');
    expect(written.slice(at(start), at(start + 5))).toBe('𝟬𝟲 𝟭𝟮');
    expect(written.slice(at(text.indexOf('05')), at(text.indexOf(' end')))).toBe('٠٥');
    expect(at(text.length)).toBe(written.length);
    expect(at(0)).toBe(0);
  });
});

describe('replaceInPlainDigits', () => {
  it('replaces what a pattern of 0 to 9 finds, and leaves the rest as it was typed', () => {
    const seen: string[] = [];
    const out = replaceInPlainDigits('٣ عقود، هاتف ٠٥٠-١٢٣ أو 𝟬𝟲𝟬-𝟭𝟮𝟯', /\d{3}-\d{3}/g, (found) => {
      seen.push(found);
      return found.startsWith('050') ? '<phone>' : undefined;
    });

    expect(seen).toEqual(['050-123', '060-123']);
    expect(out).toBe('٣ عقود، هاتف <phone> أو 𝟬𝟲𝟬-𝟭𝟮𝟯');
  });

  it('gives the text itself when nothing in it is replaced', () => {
    expect(replaceInPlainDigits('٣ عقود', /\d{3}/g, () => 'x')).toBe('٣ عقود');
    expect(replaceInPlainDigits('123', /\d{3}/g, () => '')).toBe('');
  });
});

describe('phoneDigits', () => {
  it('gives the digits of a number however it is punctuated, written 0 to 9', () => {
    expect(phoneDigits('+33 (0)1 23.45-67 89')).toBe('330123456789');
    expect(phoneDigits('٠٥٠ ١٢٣ ٤٥٦٧')).toBe('0501234567');
    expect(phoneDigits('（０３）１２３４－５６７８')).toBe('0312345678');
  });
});
