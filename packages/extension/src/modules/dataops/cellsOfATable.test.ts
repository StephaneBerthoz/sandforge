import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { asSigns, cellsOf, mayHoldRows, rowsOf, signsOf } from './cellsOfATable.js';

/** A page as it is read, a sign for each character of a tag but for those that name a label. */
const paged = (html: string): string =>
  html.replace(/<[^<>]*>/g, (tag) => asSigns(tag, tag.includes('label')));

/** The rows of a text as what each cell holds, by the first sign of each. */
const read = (plain: string): string[][] =>
  [...rowsOf(plain)].map((row) => {
    const [sign] = signsOf(plain, row);
    const cells = sign === undefined ? [row] : cellsOf(plain, row, sign);
    return cells.map((cell) => plain.slice(...cell).replace(/[\ue000-\ue003]+/g, ''));
  });

describe('the rows of a table', () => {
  it.each([
    [
      'a,b,c\n1,,3',
      [
        ['a', 'b', 'c'],
        ['1', '', '3'],
      ],
    ],
    ['a;b\r\n1;2', [['a', 'b'], [''], ['1', '2']]],
    ['a\tb, c', [['a', 'b, c']]],
    ['| a | b |', [['', ' a ', ' b ', '']]],
    ['"a, of b",c', [['"a, of b"', 'c']]],
    ['5" pipe,c', [['5" pipe', 'c']]],
    ['no cell here', [['no cell here']]],
  ])('are the lines of a text: %j', (plain, rows) => {
    expect(read(plain)).toEqual(rows);
  });

  it.each([
    [
      '<table><tr><th>a</th><th>b</th></tr>\n<tr>\n<td><p>1</p></td>\n<td></td></tr></table>',
      [
        ['a', 'b'],
        ['1', ''],
      ],
    ],
    ['<tr><td data-label="x">1</td><td><b label>2</b></td></tr>', [['1', '2']]],
    ['a;b<br>1;2<p>c</p>', [['a', 'b'], ['1', '2'], ['c']]],
    ['<p>a;b</p><table><tr><td>1</td></tr></table>', [['a', 'b'], ['1']]],
  ])('are those of a page: %j', (html, rows) => {
    const cells = read(paged(html)).map((row) => row.map((cell) => cell.trim()));
    expect(cells.filter((row) => row.join('') !== '')).toEqual(rows);
  });

  it('keeps each character of a text where it stood', () => {
    const html = '<table><tr><td label="a">1</td><td>2</td></tr></table><p>3';
    expect(paged(html)).toHaveLength(html.length);
    expect(paged(html).indexOf('3')).toBe(html.indexOf('3'));
  });

  it('are looked for in a text that has a sign for them', () => {
    expect(mayHoldRows('a sentence with no such sign.')).toBe(false);
    expect(mayHoldRows('a, sentence')).toBe(true);
  });

  it('have no more cells than a table does', () => {
    const plain = 'a,'.repeat(5_000);
    expect(cellsOf(plain, [0, plain.length], ',')).toEqual([]);
  });

  it('cost a time in proportion to the text', () => {
    const time = (plain: string): number => {
      const elapsed = cpuTimer();
      for (const row of rowsOf(plain)) {
        for (const sign of signsOf(plain, row)) cellsOf(plain, row, sign);
      }
      return elapsed();
    };
    for (const each of ['a"""""', '<td>', 'a;b\n', '" ']) {
      expect(time(paged(each.repeat(40_000))), each).toBeLessThan(1_500);
    }
  });
});
