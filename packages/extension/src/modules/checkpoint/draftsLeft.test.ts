import { describe, expect, it } from 'vitest';

import { draftsLeftOf } from './draftsLeft.js';

describe('draftsLeftOf', () => {
  it('puts the drafts of every pass together, counts them all and names the first', () => {
    const passes = [
      { draftsLeft: new Map([['Order', ['801a', '801b']]]) },
      {
        draftsLeft: new Map([
          ['Order', ['801c']],
          ['Contract', ['800a']],
        ]),
      },
    ];
    expect(draftsLeftOf(passes, 2)).toEqual([
      { objectApiName: 'Order', count: 3, ids: ['801a', '801b'] },
      { objectApiName: 'Contract', count: 1, ids: ['800a'] },
    ]);
  });

  it('is empty when no pass left any', () => {
    expect(draftsLeftOf([{ draftsLeft: new Map() }], 2)).toEqual([]);
  });
});
