import { describe, expect, it } from 'vitest';
import { charsetOf, windows1252 } from './charsets.js';

const bytes = (...all: number[]): Uint8Array => Uint8Array.from(all);

describe('charsetOf', () => {
  it.each([
    ['UTF-8', [0x5a, 0xc3, 0xa9], 'Zé'],
    ['iso-8859-1', [0x5a, 0xe9], 'Zé'],
    ['ISO-8859-15', [0xa4, 0xbd, 0xe9], '€œé'],
    ['windows-1252', [0x80, 0x9c, 0xe9], '€œé'],
    ['us-ascii', [0x5a], 'Z'],
  ])('reads and writes %s', (name, read, text) => {
    const charset = charsetOf(name);
    expect(charset?.text(bytes(...read))).toBe(text);
    expect([...(charset?.write(text) ?? [])]).toEqual(read);
  });

  it('gives each character with the bytes it takes', () => {
    expect(charsetOf('utf-8')?.characters(bytes(0x61, 0xc3, 0xa9, 0xe2, 0x82, 0xac))).toEqual([
      { char: 'a', bytes: 1 },
      { char: 'é', bytes: 2 },
      { char: '€', bytes: 3 },
    ]);
  });

  it('says no text of bytes that are none, and writes no letter a charset lacks', () => {
    expect(charsetOf('utf-8')?.text(bytes(0x5a, 0xe9))).toBeUndefined();
    expect(charsetOf('utf-8')?.characters(bytes(0x5a, 0xe9))).toBeUndefined();
    expect(charsetOf('iso-8859-1')?.write('ł')).toBeUndefined();
  });

  it('reads another charset the platform knows, and writes it where the text is ASCII', () => {
    const cyrillic = charsetOf('koi8-r');
    expect(cyrillic?.text(bytes(0xf0, 0xd2))).toBe('Пр');
    expect(cyrillic?.write('Grace')?.toString('latin1')).toBe('Grace');
    expect(cyrillic?.write('Пр')).toBeUndefined();
  });

  it('knows no charset by a name that is none', () => {
    expect(charsetOf('x-unknown')).toBeUndefined();
    expect(charsetOf('constructor')).toBeUndefined();
  });
});

describe('windows1252', () => {
  it('reads the signs ISO-8859-1 has no letter for', () => {
    expect(windows1252(0x92)).toBe('\u2019');
    expect(windows1252(0xe9)).toBe('é');
  });
});
