import { describe, it, expect } from 'vitest';
import { linkWords, rehearsalLinks } from './rehearsalLinks.js';

describe('rehearsalLinks', () => {
  it('counts the rows linked, and those linked on a condition, apart from the refused', () => {
    expect(rehearsalLinks({ judged: 10, passed: 4, linked: 3, linkedIfMatchedAsRead: 2 })).toEqual({
      words:
        '3 linked to a record the target holds, 2 linked only if a duplicate rule matched them ' +
        'on values written as read, ',
      refused: 1,
    });
  });

  it('says nothing of links a rehearsal counted none of', () => {
    expect(rehearsalLinks({ judged: 3, passed: 1 })).toEqual({ words: '', refused: 2 });
  });
});

describe('linkWords', () => {
  const said = (detail?: Parameters<typeof linkWords>[0]['detail']) =>
    linkWords({ objectApiName: 'Contact', ...(detail ? { detail } : {}) });

  it('says a row is linked, or on what condition, and nothing of any other refusal', () => {
    expect(said({ linkedToTheRecordItNames: true })).toBe(
      ' (a real run links it to the record the target holds)',
    );
    expect(said({ linkedIfMatchedAsRead: true })).toContain('refuses it otherwise)');
    expect(said({ statusCode: 'REQUIRED_FIELD_MISSING' })).toBe('');
    expect(said()).toBe('');
  });

  it('says how many rows the run sends again, and how many it refuses past them', () => {
    expect(said({ linkedIfMatchedAsRead: true, sentAgainAlone: 200, leftRefused: 800 })).toContain(
      'it sends 200 such rows of Contact again at most, each on its own, to learn that record, ' +
        'and refuses the 800 others)',
    );
  });
});
