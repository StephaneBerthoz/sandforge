import { describe, expect, it } from 'vitest';
import { shortfallSentence, shortObjectsOf } from './backupShortfall.js';

const WHOLE = { objectApiName: 'Lead', recordCount: 3, orgCount: 3, truncated: false };

describe('shortObjectsOf', () => {
  it('names each object a backup holds only part of, how much of it, and why', () => {
    const cut = (more: Record<string, unknown>) => ({
      objectApiName: 'Contact',
      recordCount: 700,
      truncated: true,
      ...more,
    });
    expect(shortObjectsOf([WHOLE])).toEqual([]);
    expect(shortObjectsOf([WHOLE, cut({ orgCount: 1_234, stoppedAt: 'cap' })])).toEqual([
      { objectApiName: 'Contact', held: 700, of: 1_234, why: 'cap' },
    ]);
    expect(shortObjectsOf([cut({ stoppedAt: 'failure' })])).toEqual([
      { objectApiName: 'Contact', held: 700, why: 'failure' },
    ]);
    // Taken before the reason was recorded.
    expect(shortObjectsOf([cut({})])).toEqual([{ objectApiName: 'Contact', held: 700 }]);
  });

  it('says of a file no longer all there what was read of it, whatever stopped the backup', () => {
    const read = new Map([
      ['Lead', 0],
      ['Contact', 3],
    ]);
    const contact = { objectApiName: 'Contact', recordCount: 3 };
    expect(shortObjectsOf([WHOLE, contact], read)).toEqual([
      { objectApiName: 'Lead', held: 0, of: 3, why: 'not_found' },
    ]);
    expect(
      shortObjectsOf([{ ...WHOLE, orgCount: 9, truncated: true, stoppedAt: 'cap' }], read),
    ).toEqual([{ objectApiName: 'Lead', held: 0, of: 3, why: 'not_found' }]);
  });
});

describe('shortfallSentence', () => {
  it('says each of them for the log', () => {
    expect(
      shortfallSentence([
        { objectApiName: 'Lead', held: 0, of: 3, why: 'not_found' },
        { objectApiName: 'Contact', held: 700, of: 1_234, why: 'cap' },
        { objectApiName: 'Case', held: 5, why: 'failure' },
        { objectApiName: 'Event', held: 2_000 },
        { objectApiName: 'Account', held: 0, why: 'not_reached' },
      ]),
    ).toBe(
      'Lead 0 of the 3 it listed (not found on disk), Contact 700 of 1234 (stopped at the cap), ' +
        'Case 5 (the read failed), Event 2000, Account none (the backup stopped before it)',
    );
    expect(shortfallSentence([])).toBe('');
  });
});
