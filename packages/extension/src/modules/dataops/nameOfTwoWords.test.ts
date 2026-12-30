import { describe, expect, it } from 'vitest';
import {
  isAVerbAfter,
  isNamedWithOneCapital,
  isSomeoneOfTwoWords,
  sayTheWords,
  sayWhatAThingMayDo,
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
    ['rose', 'He said "the [waters rose]"'],
    ['rose', 'the [waters Rose] crossed'],
    ['rose', 'When [waters rose] in May, we moved'],
    ['rose', 'We left when [waters rose].'],
    ['rose', 'When [waters rose], Paul called Marie, and we left'],
    ['rose', 'We left before [waters rose] above the quay'],
    ['rose', 'Late delivery. [Waters rose] overnight'],
    ['rose', '[Waters rose] by 3 cm in Paris'],
    ['rose', 'when [rose waters] the garden'],
    ['rose', 'If [rose waters] her office plants, tell Paul'],
    ['marie', 'When [marie parks] her car'],
    ['paul', 'when [paul marks] the case as done'],
    ['summer', 'The [summer rains] are late'],
    ['summer', 'the road is closed during [summer rains]'],
    ['stone', 'the [stone walls] of the shop'],
    ['rose', 'two bottles of [rose waters]'],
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
    // In a list, or after what says a customer.
    ['rose', 'Attendees: John Smith, [waters rose], Paul Roy'],
    ['rose', 'Meeting: Paul Roy and [waters rose]'],
    ['rose', 'Meeting: [waters rose] and Paul Roy'],
    ['rose', 'Quote sent to customer [waters rose].'],
    ['rose', 'Order of [banks rose], Paris'],
    ['rose', 'Saw [waters rose] today'],
    // Where a sentence opens, or after "when", with someone after them.
    ['rose', '[Waters rose] from Acme'],
    ['rose', '[Waters rose] quickly agreed'],
    ['rose', 'when [waters rose], the buyer, called'],
    ['rose', 'Once [waters rose], buyer at Acme, signs'],
    ['rose', 'if [waters rose], Acme, agrees'],
    ['rose', 'when [waters rose] from accounting calls'],
    ['rose', 'Call me before [waters rose].'],
    ['rose', 'the [waters rose] and Paul Roy meeting'],
    // Who the person is, or whose, and nothing the verb is done to.
    ['heather', 'when [heather brooks] the manager called, we agreed'],
    ['john', 'when [john wells] the new buyer calls, say yes'],
    ['paul', 'if [paul banks] the owner calls'],
    ['marie', 'if [marie parks] the lawyer writes again'],
    ['rose', 'When [rose waters] her lawyer wrote'],
    ['rose', 'when [rose waters] the garden manager called'],
    // Two people a word stands between, or before, as well as two places.
    ['sandy', 'Complaint against [sandy fields]'],
    ['sandy', 'Meeting between [sandy fields] and John Smith'],
    ['crystal', 'dispute between [crystal waters] and acme'],
    ['clay', 'Complaint against [clay banks]'],
    ['glen', 'mediation between [glen walls] and Paul Roy'],
    ['sandy', 'please loop in [sandy fields]'],
    ['summer', 'Lunch after [summer rains], at noon'],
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

describe('isNamedWithOneCapital', () => {
  const isNamed = (marked: string): boolean => {
    const first = /\[(\p{L}+)/u.exec(marked)?.[1] ?? '';
    return isNamedWithOneCapital(twoWords(marked, first.toLowerCase()));
  };

  it.each([
    'Vu avec [Rose waters]',
    '[Rose waters] a appelé',
    'Call [Rose waters] back',
    'Told [Rose waters] the file is closed',
    'Quote for [Rose waters] on Monday',
    'Close the [Rose waters] file',
    'The buyer [Rose waters] is away',
    '[Rose waters] will call',
    "[Paul marks]'s file",
    'The call from [Paul marks]',
    'Call from [Paul marks] about the invoice',
    'Contact: [Marie works]',
    'Vu avec [Marie works] hier',
  ])('is so where someone is said, and nothing the verb takes: %s', (marked) => {
    expect(isNamed(marked)).toBe(true);
  });

  it.each([
    '[Rose waters], directrice',
    '[Rose waters] from Acme',
    '[Rose waters] - Acme',
    '[Rose waters] (Acme)',
    'New lead [Rose waters]\nAcme',
    'Seen at noon: [Paul fields].',
    '[Heather brooks]: call back',
  ])('is so where the verb wants a thing and none is said: %s', (marked) => {
    expect(isNamed(marked)).toBe(true);
  });

  it.each([
    'The call from [Paul marks] the start',
    'Email from [Rose fields] the same question',
    'The email from [Paul marks] a change',
    'The meeting with [Marie works] for me',
    'The meeting with [Marie works] better',
    'The meeting with [Marie works]',
    'The parcel for [Paul sails] on Monday',
    '[Rose waters] the garden',
    '[Rose waters] a tree',
    '[Paul fields] calls from customers',
    '[Paul marks] replies as read',
    // What it is done to stands before it.
    'These are the plants [Rose waters].',
    'The garden [Rose waters] is large',
    'What [Paul fields], we answer',
    'The shop where [Marie works] is closed',
    'It grows because [Rose waters].',
    // A thing with its capital.
    'Two bottles of [Rose waters], one box',
    '2 [Rose waters], 1 box',
    // Those that say something alone.
    '[Marie parks], then walks',
    '[Paul speaks] from the stage',
  ])('is not where it may be what someone or something does: %s', (marked) => {
    expect(isNamed(marked)).toBe(false);
  });
});

describe('the words themselves', () => {
  it('knows the last names that are a verb after a first name', () => {
    expect(['waters', 'parks', 'marks'].map(isAVerbAfter)).toEqual([true, true, true]);
    expect(['dupont', 'king', 'water'].map(isAVerbAfter)).toEqual([false, false, false]);
  });

  it('knows what the rains may do, and no one whose last name they are', () => {
    const isDone = (marked: string, first = 'may'): boolean =>
      sayWhatAThingMayDo(twoWords(marked, first));
    expect(isDone('The [rains may] flood the site')).toBe(true);
    expect(isDone('the [rains will] damage the stock', 'will')).toBe(true);
    for (const marked of [
      'Vu [rains may] hier',
      'close the [rains may] account',
      'the [rains may] complaint',
    ]) {
      expect(isDone(marked), marked).toBe(false);
    }
    expect(isDone('the [brooks will] flood', 'will')).toBe(false);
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
