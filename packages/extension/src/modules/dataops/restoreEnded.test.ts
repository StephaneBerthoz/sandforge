import { describe, expect, it } from 'vitest';
import { restoreEndedOf } from './restoreEnded.js';

const TOTALS = { totalRestored: 3, totalBroughtBack: 1, totalFailed: 2, totalUnchanged: 4 };
const NONE = {
  cancelled: false,
  errors: [],
  shortfall: [],
  leftRecords: false,
  maskingCounts: false,
  rest: [],
};

describe('restoreEndedOf', () => {
  it('carries the counts, the first refusal in the org’s words, and what nothing else says', () => {
    expect(
      restoreEndedOf('uat', TOTALS, {
        ...NONE,
        errors: [
          { objectApiName: 'Contact', message: 'REQUIRED_FIELD_MISSING: Name is required' },
          { objectApiName: 'Contact', message: 'another' },
        ],
        maskingCounts: true,
        rest: ['the masking in slices set-1 is still open', '', 'The rules of uat wrote nothing.'],
      }),
    ).toEqual({
      org: 'uat',
      written: 3,
      broughtBack: 1,
      unchanged: 4,
      failed: 2,
      refusal: { objectApiName: 'Contact', said: 'REQUIRED_FIELD_MISSING: Name is required' },
      maskingCounts: true,
      listed: true,
      rest: ['The masking in slices set-1 is still open.', 'The rules of uat wrote nothing.'],
    });
  });

  it('carries each object its backup held only part of, and why', () => {
    const shortfall = [
      { objectApiName: 'Contact', held: 0, of: 450, why: 'not_found' as const },
      { objectApiName: 'Account', held: 0, why: 'not_reached' as const },
    ];
    expect(restoreEndedOf('uat', TOTALS, { ...NONE, shortfall })).toMatchObject({ shortfall });
  });

  it('says that a Stop ended it, and names no refusal when there was none', () => {
    const said = restoreEndedOf('uat', { ...TOTALS, totalFailed: 0 }, { ...NONE, cancelled: true });
    expect(said).toMatchObject({ cancelled: true, failed: 0, rest: [] });
    expect(said).not.toHaveProperty('refusal');
    expect(said).not.toHaveProperty('shortfall');
    expect(said).not.toHaveProperty('maskingCounts');
  });

  it('sends to its page only for what the page lists', () => {
    const none = { ...TOTALS, totalFailed: 0 };
    for (const said of [{ cancelled: true }, { rest: ['a rule wrote 3 sets'] }]) {
      expect(restoreEndedOf('uat', none, { ...NONE, ...said })).not.toHaveProperty('listed');
    }
    for (const left of [
      restoreEndedOf('uat', TOTALS, NONE),
      restoreEndedOf('uat', none, { ...NONE, leftRecords: true }),
      restoreEndedOf('uat', none, { ...NONE, maskingCounts: true }),
      restoreEndedOf('uat', none, {
        ...NONE,
        shortfall: [{ objectApiName: 'Contact', held: 1, of: 2, why: 'cap' }],
      }),
    ]) {
      expect(left).toMatchObject({ listed: true });
    }
  });
});
