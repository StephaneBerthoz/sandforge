import { describe, expect, it } from 'vitest';

import { rootsChosenWords, windowWords } from './rootsChosenWords.js';

describe('windowWords', () => {
  it('says what dates the roots, from and to when', () => {
    expect(windowWords({ field: 'CreatedDate', from: '2025-01-01', to: '2025-07-01' })).toBe(
      'roots created from 2025-01-01 to before 2025-07-01',
    );
    expect(windowWords({ field: 'LastModifiedDate', from: '2025-01-01' })).toBe(
      'roots last modified from 2025-01-01',
    );
  });
});

describe('rootsChosenWords', () => {
  it('says the window, each filter without the value it compares with, and what is stratified', () => {
    expect(
      rootsChosenWords({
        window: { field: 'CreatedDate', to: '2025-07-01' },
        where: [{ objectApiName: 'Contact', where: "LastName = 'Quorvath'" }],
        strata: [{ objectApiName: 'Case', field: 'Status', values: 4 }],
      }),
    ).toEqual([
      'roots created to before 2025-07-01',
      "Contact where LastName = '…'",
      'Case stratified by Status (4 value(s))',
    ]);
  });

  it('says nothing of a draw among every root', () => {
    expect(rootsChosenWords({})).toEqual([]);
  });
});
