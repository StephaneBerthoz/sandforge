import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import {
  goesOnInLowerCase,
  isCutByOne,
  isATitleBefore,
  PARTED,
  readWithin,
} from './wordsParted.js';

const NAMES = /^(?:astrid|lindqvist|waters|rose|le|vorlatin|astridlindqvist|waters12)$/i;

/** A line where `|` stands for a tag, with what each reads as; `?` after one that may read as nothing too. */
const read = (line: string): string => {
  const parts = line.split('|');
  const places: number[] = [];
  let at = 0;
  for (const part of parts.slice(0, -1)) places.push((at += part.length));
  const reads = readWithin(parts.join(''), places, (word) => NAMES.test(word));
  return parts.reduce((said, part, next) => {
    const each = reads.get(places[next - 1]);
    const written = each?.reads === PARTED ? ' | ' : (each?.reads ?? '');
    return said + written + (each && !each.isSure ? '?' : '') + part;
  });
};

describe('readWithin', () => {
  it.each([
    ['Lind|qvist', 'Lindqvist'],
    ['L|ind|qvi|st a dit', 'Lindqvist a dit'],
    ['Astrid|Lindqvist', 'Astrid Lindqvist'],
    ['Lind|qvist|Astrid', 'Lindqvist Astrid'],
    ['Contact|Lindqvist', 'Contact | Lindqvist'],
    ['Lindqvist|Contact', 'Lindqvist | Contact'],
    ['Contact|Lind|qvist', 'Contact | Lindqvist'],
    // A login of theirs too, "waters12".
    ['Waters|12', 'Waters | ?12'],
    // One of two letters may be the start of another word.
    ['Le|Contact', 'Le | ?Contact'],
    ['Contact|Client', 'Contact | ?Client'],
  ])('tells a word a tag cuts from two by the names it knows: %s', (line, expected) => {
    expect(read(line)).toBe(expected);
  });

  it.each([
    ['M|me Waters', 'Mme Waters'],
    ['D|r. Waters', 'Dr. Waters'],
    ['Mme|Waters', 'Mme Waters'],
    ['Contact|Mm|e Waters', 'Contact | ?Mme Waters'],
    ['Mme Waters R|ef 12', 'Mme Waters Ref 12'],
  ])('reads a title, and a word that goes on in lower case, as one: %s', (line, expected) => {
    expect(read(line)).toBe(expected);
  });

  it.each([
    ['val|jean@acme.example', 'valjean@acme.example'],
    ['Contact|val|jean@acme.example', 'Contact | ?valjean@acme.example'],
    ['zq@acme|.example', 'zq@acme.example'],
    ['zq@acme.|example', 'zq@acme.example'],
    ['mail|zq@acme.example', 'mail | ?zq@acme.example'],
    ['Lind|qvist|zq@acme.example', 'Lindqvist | zq@acme.example'],
    ['zq@acme.example|val|jean@acme.example', 'zq@acme.example | valjean@acme.example'],
    ['@|lindqvist', '@lindqvist'],
  ])('reads an address on over a tag, and none into another word: %s', (line, expected) => {
    expect(read(line)).toBe(expected);
  });

  it.each([
    ['Contact|https://x.example/in/a|strid', 'Contact | https://x.example/in/astrid'],
    ['Contact|http|s://x.ex|ample/in/a', 'Contact | https://x.example/in/a'],
    ['www.x.example/Contact|Client', 'www.x.example/ContactClient'],
    [
      'https://x.example/in/astrid-lindqvist|Contact',
      'https://x.example/in/astrid-lindqvist | ?Contact',
    ],
  ])('reads a link on over a tag, from where it begins: %s', (line, expected) => {
    expect(read(line)).toBe(expected);
  });

  it.each([
    ['Contact|07 1|1 22 33 44', 'Contact | 07 11 22 33 44'],
    ['Lindqvist|07 11 22 33 4|4|zq@acme.example', 'Lindqvist | 07 11 22 33 44 | zq@acme.example'],
    ['07 11 22 33 44|4111 1|111 1111 1111', '07 11 22 33 44 | 4111 1111 1111 1111'],
    ['12|4111 1111 1111 1|111', '12 | 4111 1111 1111 1111'],
    ['Client|FR7|6 3000 6000 0112 3456 7890 189', 'Client | FR76 3000 6000 0112 3456 7890 189'],
    ['Contact|+33 7 1|1 22 33 44', 'Contact | +33 7 11 22 33 44'],
    // Its start is a number too: it goes on to the end of its digits, a count after it or not.
    ['Tel 0171/1|234|567 12', 'Tel 0171/1234567 12'],
    // Two counts prove nothing: read as one number, then as two.
    ['12|500', '12 | ?500'],
  ])('tells a number that proves what it is from what stands beside it: %s', (line, expected) => {
    expect(read(line)).toBe(expected);
  });

  it('costs no more a tag however many cut the numbers and the words of a long line', () => {
    const line = 'Lindqvist07 11 22 33 44Contact12 500 ';
    const all = line.repeat(4_000);
    const places = Array.from({ length: 4_000 }, (_, at) =>
      [4, 9, 13, 23, 30, 33].map((place) => at * line.length + place),
    ).flat();
    const worked = cpuTimer();
    expect(readWithin(all, places, (word) => NAMES.test(word)).size).toBeGreaterThan(16_000);
    expect(worked()).toBeLessThan(8_000);
  });
});

describe('isCutByOne', () => {
  it('tells a number up to an end from one that ends before it', () => {
    const isCut = (line: string): boolean => {
      const place = line.indexOf('|');
      const said = line.replaceAll('|', '');
      return isCutByOne(said, place, line.lastIndexOf('|') - 1);
    };
    expect(isCut('1 85 05 78 006 084 9|1| colis')).toBe(true);
    expect(isCut('carte 4111 1111 1111 11|11|')).toBe(true);
    expect(isCut('07 11 22 33 44|2|')).toBe(false);
    expect(isCut('+33 7 11 22 33 44|2|')).toBe(false);
    expect(isCut('12 500 000|2| pièces')).toBe(false);
  });
});

describe('goesOnInLowerCase', () => {
  it('goes back over a word in lower case, but for one an address is told by', () => {
    expect(goesOnInLowerCase(['val'])).toBe(true);
    expect(goesOnInLowerCase(['Contact', 'va', 'l'])).toBe(true);
    expect(goesOnInLowerCase(['Contact'])).toBe(false);
    expect(goesOnInLowerCase(['mail'])).toBe(false);
    expect(goesOnInLowerCase(['contac', 'to'])).toBe(false);
    expect(goesOnInLowerCase([])).toBe(false);
  });
});

describe('isATitleBefore', () => {
  it('tells a title whole before a name with its capital', () => {
    expect(isATitleBefore('Mme', 'Waters')).toBe(true);
    expect(isATitleBefore('Mme', 'waters')).toBe(false);
    expect(isATitleBefore('M', 'Waters')).toBe(false);
    expect(isATitleBefore('Contact', 'Waters')).toBe(false);
  });
});
