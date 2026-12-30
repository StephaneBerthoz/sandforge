import { describe, expect, it } from 'vitest';
import {
  isAfterThe,
  isAVerbAfter,
  isSomeoneOfTwoWords,
  sayTheWords,
  writesCapitals,
  type TwoWords,
} from './nameOfTwoWords.js';

/** The two words of a text between brackets, "the [waters rose] by 3 cm", as the names of someone. */
function twoWords(marked: string, first: string): TwoWords {
  const start = marked.indexOf('[');
  const text = marked.replace(/[[\]]/g, '');
  const end = marked.indexOf(']') - 1;
  const both = text
    .slice(start, end)
    .toLowerCase()
    .split(/[\s,]+/);
  return {
    text,
    start,
    end,
    first,
    last: both.find((word) => word !== first) ?? '',
    isTurned: both[0] !== first,
    hasCapitals: () => writesCapitals(text),
  };
}

describe('sayTheWords', () => {
  it.each([
    ['rose', 'the [waters rose]'],
    ['rose', 'The [waters rose] by 3 cm'],
    ['rose', 'the [Waters rose] above the quay'],
    ['rose', 'last night the [waters rose] quickly'],
    ['rose', 'the [king rose] to speak'],
    ['rose', 'the [sun rose], the team left'],
    ['rose', 'Those [stocks rose] again'],
    ['rose', 'the [waters Rose] crossed'],
    ['rose', 'When [waters rose] in May, we moved'],
    ['rose', 'Late delivery. [Waters rose] overnight'],
    ['rose', 'when [rose waters] the garden'],
    ['marie', 'When [marie parks] her car'],
    ['summer', 'The [summer rains] are late'],
    ['summer', 'after [summer rains] the road is closed'],
    ['stone', 'the [stone walls] of the shop'],
    ['river', 'along [river banks]'],
    ['rose', 'two bottles of [rose waters]'],
    ['stone', 'a cottage behind [stone walls]'],
  ])('is so where what stands beside them says the words, %s: %s', (first, marked) => {
    expect(sayTheWords(twoWords(marked, first))).toBe(true);
  });

  it.each([
    // In haste, in a text without capitals and in one that writes them.
    ['rose', '[rose waters] a appelé'],
    ['rose', 'vu [waters rose] in paris'],
    ['rose', 'Quote for [rose waters], call tomorrow'],
    ['rose', 'New customer [rose waters]'],
    ['rose', 'John and [rose waters] agreed'],
    // Called, met, told, or whose something is.
    ['rose', 'told [rose waters] the file is closed'],
    ['heather', 'Too late, said [heather brooks] the manager'],
    ['rose', 'the [rose waters] file'],
    ['rose', 'the [waters rose] file'],
    ['rose', 'when [rose waters] called'],
    ['summer', 'The [summer rains] account'],
    ['summer', 'Meeting after [summer rains] called'],
    // A last name marked as one, or with a capital no sentence gives it there.
    ['rose', 'The [WATERS rose] order'],
    ['rose', 'Seen [Waters, rose] in Paris'],
    ['rose', 'New client [Waters rose] in Paris'],
    ['rose', 'Update by [waters rose] in May'],
    ['rose', 'New lead. [Waters rose], Acme'],
    // No sentence says them of that first name.
    ['june', 'the [waters june]'],
    ['heather', 'the [heather brooks]'],
  ])('is not where they may be the name typed in haste, %s: %s', (first, marked) => {
    expect(sayTheWords(twoWords(marked, first))).toBe(false);
  });
});

describe('isSomeoneOfTwoWords', () => {
  it.each([
    'Vu avec [Rose waters] hier',
    '[Rose waters] a appelé',
    '[Rose waters] is on holiday',
    'Contact: [Rose waters]',
    'Assigned to [Rose waters]',
    'Regards,\n[Rose waters]\nAcme',
    'Seen [Rose waters], 06 00 00 00 00',
    'Seen [Rose waters] <rose@example.com>',
    'Dossier [Rose waters]',
    '[Rose waters] au téléphone',
  ])('is so beside a word that says someone: %s', (marked) => {
    expect(isSomeoneOfTwoWords(twoWords(marked, 'rose'))).toBe(true);
  });

  it.each([
    '[Rose waters] the garden',
    'While [Rose waters] the plants, Paul waits',
    'A shop with [stone walls]',
    'Filled with [rose waters]',
    'Thanks to the frost and to [Rose waters] are low',
  ])('is not beside what says the words: %s', (marked) => {
    expect(isSomeoneOfTwoWords(twoWords(marked, 'rose'))).toBe(false);
  });
});

describe('the words themselves', () => {
  it('knows the last names that are a verb after a first name', () => {
    expect(['waters', 'parks', 'marks'].map(isAVerbAfter)).toEqual([true, true, true]);
    expect(['dupont', 'king', 'water'].map(isAVerbAfter)).toEqual([false, false, false]);
  });

  it('knows a thing by the article before it', () => {
    expect(isAfterThe(twoWords('The [rains may] flood the site', 'may'))).toBe(true);
    expect(isAfterThe(twoWords('Vu [rains may] hier', 'may'))).toBe(false);
  });

  it('takes no acronym nor "I" for a text that writes its capitals', () => {
    expect(['Vu rose', 'the Waters rose', 'Élodie'].map(writesCapitals)).toEqual([
      true,
      true,
      true,
    ]);
    expect(['vu rose', 'I saw rose, SAV 12', 'THE WATERS'].map(writesCapitals)).toEqual([
      false,
      false,
      false,
    ]);
  });
});
