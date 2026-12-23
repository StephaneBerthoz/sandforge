import { describe, it, expect } from 'vitest';
import { rehearsalLinks } from './rehearsalLinks.js';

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
