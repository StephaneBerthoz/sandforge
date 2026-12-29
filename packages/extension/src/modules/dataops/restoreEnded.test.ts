import { describe, expect, it } from 'vitest';
import { restoreEndedOf } from './restoreEnded.js';

const TOTALS = { totalRestored: 3, totalBroughtBack: 1, totalFailed: 2, totalUnchanged: 4 };

describe('restoreEndedOf', () => {
  it('carries the counts, the first refusal in the org’s words, and what nothing else says', () => {
    expect(
      restoreEndedOf(
        'uat',
        TOTALS,
        false,
        [
          { objectApiName: 'Contact', message: 'REQUIRED_FIELD_MISSING: Name is required' },
          { objectApiName: 'Contact', message: 'another' },
        ],
        ['the masking in slices set-1 is still open', '', 'The rules of uat wrote nothing.'],
        true,
      ),
    ).toEqual({
      org: 'uat',
      written: 3,
      broughtBack: 1,
      unchanged: 4,
      failed: 2,
      refusal: { objectApiName: 'Contact', said: 'REQUIRED_FIELD_MISSING: Name is required' },
      maskingCounts: true,
      rest: ['The masking in slices set-1 is still open.', 'The rules of uat wrote nothing.'],
    });
  });

  it('says that a Stop ended it, and names no refusal when there was none', () => {
    const said = restoreEndedOf('uat', { ...TOTALS, totalFailed: 0 }, true, [], []);
    expect(said).toMatchObject({ cancelled: true, failed: 0, rest: [] });
    expect(said).not.toHaveProperty('refusal');
    expect(said).not.toHaveProperty('maskingCounts');
  });
});
