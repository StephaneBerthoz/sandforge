import { describe, expect, it } from 'vitest';
import { keptByOption, keptRegardlessWords, recordsOf } from './keptRegardless.js';

describe('keptByOption', () => {
  it('tells what the option deletes of the records kept from what the org refused, which it leaves as well', () => {
    const { taken, regardless } = keptByOption([
      { object: 'Account', kept: 3, refused: 1, keptRegardless: 1 },
      { object: 'Contact', kept: 2, refused: 0 },
      { object: 'Order', kept: 1, refused: 1 },
      { object: 'Case', kept: 0, refused: 0 },
    ]);

    expect(taken).toEqual([
      { object: 'Account', records: 1 },
      { object: 'Contact', records: 2 },
    ]);
    expect(regardless).toEqual([
      { object: 'Account', records: 2 },
      { object: 'Order', records: 1 },
    ]);
    expect(recordsOf(regardless)).toBe(3);
  });
});

describe('keptRegardlessWords', () => {
  it('says how many of them the option leaves, where it deletes the others', () => {
    expect(keptRegardlessWords('env destroy --include-changed', '2 of them')).toBe(
      'The org refused to delete 2 of them, or what they go with, or could not say what hangs ' +
        'from them, and env destroy --include-changed deletes none of those: settle what it said ' +
        'of them',
    );
  });
});
