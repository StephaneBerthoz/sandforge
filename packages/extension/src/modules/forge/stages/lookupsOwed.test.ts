import { describe, expect, it } from 'vitest';
import { LookupsOwed, lookupsOwedIn, RECORDS_NAMED, recordsOwing } from './lookupsOwed.js';

describe('the lookups a run still owes', () => {
  it('counts them by object and field, the id of the record left out', () => {
    const owed = new LookupsOwed();
    owed.add('Contact', { Id: '003A', AccountId: '001A', ReportsToId: '003B' });
    owed.add('Contact', { Id: '003C', AccountId: '001A' });
    expect(owed.count).toBe(3);
    expect(owed.list()).toEqual([
      { objectApiName: 'Contact', field: 'AccountId', count: 2, recordIds: ['003A', '003C'] },
      { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: ['003A'] },
    ]);
  });

  it('names the first records only, and counts them all', () => {
    const owed = new LookupsOwed();
    for (let n = 0; n < RECORDS_NAMED + 5; n++)
      owed.add('Account', { Id: `001${n}`, ParentId: 'x' });
    const [lookup] = owed.list();
    expect(lookup?.recordIds).toHaveLength(RECORDS_NAMED);
    expect(lookup?.count).toBe(RECORDS_NAMED + 5);
    expect(lookup && recordsOwing(lookup)).toMatch(/^0010, 0011, .* and 5 more$/);
  });

  it('adds up what several reports say, and says nothing of reports that owe none', () => {
    const lookup = { objectApiName: 'Account', field: 'ParentId', count: 1 };
    expect(
      lookupsOwedIn([
        { lookupsOwed: [{ ...lookup, recordIds: ['001A'] }] },
        {},
        { lookupsOwed: [{ ...lookup, recordIds: ['001B'] }] },
      ]),
    ).toEqual([{ ...lookup, count: 2, recordIds: ['001A', '001B'] }]);
    expect(lookupsOwedIn([{}])).toEqual([]);
    expect(lookupsOwedIn(undefined)).toEqual([]);
  });

  it('names one record without saying how many more there are', () => {
    expect(
      recordsOwing({ objectApiName: 'Account', field: 'ParentId', count: 1, recordIds: ['001A'] }),
    ).toBe('001A');
  });
});
