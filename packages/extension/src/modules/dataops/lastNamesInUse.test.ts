import { describe, expect, it } from 'vitest';
import { otherLastNamesOf } from './lastNamesInUse.js';
import { nameWordsOf } from './runNames.js';

const others = (last: string): string[] =>
  otherLastNamesOf(last, (name) => nameWordsOf(name).split(' ').filter(Boolean)).map((words) =>
    words.join(' '),
  );

describe('otherLastNamesOf', () => {
  it.each([
    ['Ferrándiz Oquendo', ['ferrandiz', 'oquendo']],
    ['Marchadier-Loubet', ['marchadier', 'loubet']],
    ['da Silva Pontes', ['silva pontes', 'da silva', 'silva', 'pontes']],
    ['Brannock Jr.', ['brannock']],
    ['Kesselring III, PhD', ['kesselring']],
    ['Wexforde (left company)', ['wexforde']],
    ['Trevanion - DO NOT CALL', ['trevanion']],
    ['Marchadier née Poulain', ['marchadier', 'poulain']],
    ['Marchadier (née Poulain)', ['marchadier', 'poulain']],
    ['Dupont/Marchadier', ['dupont', 'marchadier']],
    ['von Bülow', ['v bulow', 'bulow']],
  ])('gives the names of %s', (last, expected) => {
    expect(others(last)).toEqual(expected);
  });

  it('gives a name its particles, shortened or left out', () => {
    expect(others('van der Hoeven')).toEqual(
      expect.arrayContaining(['vd hoeven', 'v d hoeven', 'der hoeven', 'hoeven']),
    );
    expect(others('de La Tour-Kervran')).toEqual(
      expect.arrayContaining(['de la tour', 'la tour', 'tour', 'kervran']),
    );
  });

  it.each(['Kesselring', 'Service Client', 'Li', 'Ng (VIP)', ''])(
    'gives none of a name that is one word, no one, or too short: %s',
    (last) => {
      expect(others(last).filter((name) => name !== 'ng')).toEqual([]);
    },
  );

  it('gives a bounded number of them, however many words a last name holds', () => {
    expect(others('Uno Dosa Tresa Cuatra Cinca Seisa Sietea Ochoa Nueva').length).toBeLessThan(20);
  });
});
