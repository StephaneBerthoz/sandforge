import { describe, expect, it } from 'vitest';
import { CreatedKeys } from './createdKeys.js';

describe('CreatedKeys', () => {
  it('keeps what a load created per object, in the order it wrote it, and which it dated', () => {
    const created = new CreatedKeys();
    created.add('Account', 'Account-1');
    created.add('Contact', 'Contact-1', true);
    created.add('Account', 'Account-2');

    expect(created.keysOf('Account')).toEqual(['Account-1', 'Account-2']);
    expect(created.keysOf('Case')).toEqual([]);
    expect(created.sentAuditDates('Contact')).toBe(true);
    expect(created.sentAuditDates('Account')).toBe(false);
  });

  it('lists those of the loads before it first, one entry an object', () => {
    const created = new CreatedKeys();
    created.add('Account', 'Account-2');
    created.add('Case', 'Case-1');

    expect(created.list([{ objectApiName: 'Account', referenceIds: ['Account-1'] }])).toEqual([
      { objectApiName: 'Account', referenceIds: ['Account-1', 'Account-2'] },
      { objectApiName: 'Case', referenceIds: ['Case-1'] },
    ]);
  });

  it('tells the records of an object it created by their ids, not those it reused nor another object’s', () => {
    const created = new CreatedKeys();
    created.add('Account', 'Account-1');
    created.add('Contact', 'Contact-1');
    const createdIn = created.createdIn(
      'Account',
      new Map([
        ['Account-1', '001A'],
        ['Account-2', '001B'],
        ['Contact-1', '003A'],
      ]),
    );

    expect(['001A', '001B', '003A'].map(createdIn)).toEqual([true, false, false]);
  });
});
