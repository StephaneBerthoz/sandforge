import { describe, expect, it } from 'vitest';
import {
  apartFrom,
  changed,
  matchesIn,
  overlapping,
  PiecesRead,
  readThrough,
  shifted,
  type Reading,
} from './textReading.js';

/** A text with each `%XX` of ASCII read, and a change written back so where it was. */
function escapes(text: string): Reading | undefined {
  const pieces = [...text.matchAll(/%([\dA-F]{2})/g)].map((match) => ({
    start: match.index,
    end: match.index + 3,
    reads: String.fromCharCode(parseInt(match[1], 16)),
  }));
  return pieces.length === 0
    ? undefined
    : new PiecesRead(text, pieces, (replacement, stretch) =>
        stretch.includes('%') ? replacement.replaceAll('@', '%40') : replacement,
      );
}

/** What a word becomes, looked for in what a text reads. */
const written = (text: string, reading: Reading, word: string, by: string): string => {
  const start = reading.text.indexOf(word);
  return changed(text, reading.back([{ start, end: start + word.length, replacement: by }]));
};

describe('PiecesRead', () => {
  const text = 'a%20b zq%40acme.example, z%40y';
  const reading = new PiecesRead(text, [
    { start: 1, end: 4, reads: ' ' },
    { start: 8, end: 11, reads: '@' },
    { start: 26, end: 29, reads: '@' },
  ]);

  it('reads each piece as what it stands for, and the rest as it is written', () => {
    expect(reading.text).toBe('a b zq@acme.example, z@y');
  });

  it('writes a change where the text it replaces is written, every other byte kept', () => {
    expect(written(text, reading, 'zq@acme.example', 'X')).toBe('a%20b X, z%40y');
    expect(written(text, reading, 'z@y', 'X')).toBe('a%20b zq%40acme.example, X');
    expect(written(text, reading, 'b', 'X')).toBe('a%20X zq%40acme.example, z%40y');
  });

  it('takes a sign read as nothing with the word it cuts, and leaves the one beside it', () => {
    const cut = '-ze-l- mi';
    const read = new PiecesRead(
      cut,
      [0, 3, 5].map((start) => ({ start, end: start + 1, reads: '' })),
    );
    expect(read.text).toBe('zel mi');
    expect(written(cut, read, 'zel', 'X')).toBe('-X- mi');
    expect(read.runsOverACut(0, 3)).toBe(true);
    expect(read.runsOverACut(0, 2)).toBe(false);
    expect(read.runsOverACut(4, 6)).toBe(false);
  });

  it('takes whole a piece read as several characters', () => {
    const read = new PiecesRead('x[AB]y', [{ start: 1, end: 5, reads: 'ab' }]);
    expect(written('x[AB]y', read, 'b', 'Z')).toBe('xZy');
    expect(written('x[AB]y', read, 'xa', 'Z')).toBe('Zy');
  });
});

describe('readThrough', () => {
  it('reads what the first reading gives by the next, and writes back through both', () => {
    const text = 'to zq%2540acme.example now';
    const reading = readThrough(text, [
      (each) =>
        new PiecesRead(each, [{ start: 5, end: 8, reads: '%' }], (by) => by.replaceAll('%', '%25')),
      escapes,
    ]);
    expect(reading?.text).toBe('to zq@acme.example now');
    expect(reading && written(text, reading, 'zq@acme.example', 'r@example.invalid')).toBe(
      'to r%2540example.invalid now',
    );
  });

  it('is none for a text no reading reads otherwise', () => {
    expect(readThrough('plain', [escapes])).toBeUndefined();
  });
});

describe('changed', () => {
  it('gives back the text itself where nothing changes', () => {
    expect(changed('plain', [])).toBe('plain');
  });

  it('makes each change where a part of the text stands', () => {
    const changes = shifted([{ start: 0, end: 1, replacement: 'X' }], 2);
    expect(changed('abcd', changes)).toBe('abXd');
  });
});

describe('overlapping', () => {
  it('gives the changes over a stretch, and none that only touches it', () => {
    const changes = [
      { start: 0, end: 4, replacement: 'a' },
      { start: 4, end: 6, replacement: 'b' },
      { start: 9, end: 12, replacement: 'c' },
    ];
    expect(overlapping(changes, { start: 4, end: 9 })).toEqual([changes[1]]);
    expect(overlapping(changes, { start: 3, end: 10 })).toEqual(changes);
    expect(overlapping(changes, { start: 6, end: 9 })).toEqual([]);
    expect(overlapping([], { start: 0, end: 9 })).toEqual([]);
  });
});

describe('apartFrom', () => {
  it('says whether a stretch is over none of some others, in any order and over each other', () => {
    const isApart = apartFrom([
      [9, 12],
      [0, 4],
      [2, 6],
      [3, 5],
    ]);
    expect([isApart(6, 9), isApart(12, 20)]).toEqual([true, true]);
    expect([isApart(5, 7), isApart(8, 10), isApart(3, 4), isApart(0, 20)]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(apartFrom([])(0, 9)).toBe(true);
  });
});

describe('matchesIn', () => {
  it('gives every match of a global pattern, at each call', () => {
    const digits = /\d+/g;
    const all = (text: string): Array<[number, string]> =>
      Array.from(matchesIn(text, digits), ({ 0: found, index }) => [index, found]);
    expect(all('12 a 345')).toEqual([
      [0, '12'],
      [5, '345'],
    ]);
    expect(all('none')).toEqual([]);
    expect(all('7')).toEqual([[0, '7']]);
  });
});
