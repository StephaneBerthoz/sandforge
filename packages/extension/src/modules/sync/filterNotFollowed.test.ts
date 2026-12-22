import { describe, expect, it } from 'vitest';
import { filterNotFollowed } from './filterNotFollowed.js';

describe('filterNotFollowed', () => {
  it.each([
    ['a field of a parent', "Account.Type = 'Customer' AND Status = 'New'", ['Account.Type']],
    ['a parent of a parent', 'Account.Owner.IsActive = true', ['Account.Owner.IsActive']],
    ['a date that comes', 'CloseDate <= TODAY', ['TODAY']],
    [
      'a date span',
      'CloseDate = next_n_days:7 OR CloseDate = THIS_MONTH',
      ['NEXT_N_DAYS:7', 'THIS_MONTH'],
    ],
    ['an age', 'CreatedDate < LAST_N_DAYS:30', ['LAST_N_DAYS:30']],
    ['an age, denied', 'NOT (CreatedDate = LAST_N_DAYS:30)', ['LAST_N_DAYS:30']],
    [
      'a semi-join',
      "Id IN (SELECT AccountId FROM Opportunity WHERE Amount > 10 AND Name IN ('a'))",
      ['Opportunity'],
    ],
    ['the same field twice', "Account.Type = 'A' OR account.type = 'B'", ['Account.Type']],
  ])('tells %s', (_what, where, told) => {
    expect(filterNotFollowed('Contact', where)).toEqual(told);
  });

  it.each([
    ['no filter', undefined],
    ['an empty one', '  '],
    ['the record’s own fields', "Type = 'Customer' AND Amount > 10.5"],
    [
      'a value that reads as a path or a date',
      "Name = 'Account.Type TODAY' AND Note__c = 'it\\'s TODAY'",
    ],
    ['a fixed date', 'CreatedDate > 2026-10-01T00:00:00.000Z'],
    [
      'records created or changed lately',
      'CreatedDate = LAST_N_DAYS:30 AND LastModifiedDate >= THIS_YEAR',
    ],
    ['the record type, which only an edit changes', "RecordType.DeveloperName = 'Partner'"],
    ['the object named before its own field', 'Contact.Email != null'],
  ])('tells nothing of %s', (_what, where) => {
    expect(filterNotFollowed('Contact', where)).toEqual([]);
  });

  it('tells a formula over another record, the clock or another such formula, and no other', () => {
    const fields = [
      { name: 'Parent_Tier__c', calculated: true, calculatedFormula: 'TEXT(Account.Tier__c)' },
      { name: 'Overdue__c', calculated: true, calculatedFormula: 'Due__c < TODAY()' },
      { name: 'Alert__c', calculated: true, calculatedFormula: 'AND(Overdue__c, Open__c)' },
      { name: 'Total__c', calculated: true, calculatedFormula: 'Price__c * 1.2 & "Account.Name"' },
      { name: 'Untold__c', calculated: true },
      { name: 'Open__c', calculated: false },
    ];
    const told = (where: string) => filterNotFollowed('Contact', where, fields);

    expect(told("Parent_Tier__c = 'Gold'")).toEqual(['Parent_Tier__c']);
    expect(told('overdue__c = true')).toEqual(['Overdue__c']);
    expect(told('Alert__c = true')).toEqual(['Alert__c']);
    expect(told('Total__c > 10 AND Open__c = true')).toEqual([]);
    // Its text not given to this user: it may.
    expect(told('Untold__c = 1')).toEqual(['Untold__c']);
  });

  it('ends on formulas that read each other', () => {
    const fields = [
      { name: 'A__c', calculated: true, calculatedFormula: 'B__c' },
      { name: 'B__c', calculated: true, calculatedFormula: 'A__c' },
    ];
    expect(filterNotFollowed('Contact', 'A__c = 1', fields)).toEqual([]);
  });
});
