import { describe, expect, it } from 'vitest';
import { withArgsSpelled, type ObjectsNamed } from './objectNames.js';

const line = (over: Partial<ObjectsNamed> = {}): ObjectsNamed => ({
  tables: undefined,
  excludedObjects: [],
  objectSoqlFilters: {},
  fieldMappings: {},
  ...over,
});

describe('withArgsSpelled', () => {
  it('names the tables, the query’s object and every choice as the source spells them', () => {
    expect(
      withArgsSpelled(
        line({
          tables: [{ objectApiName: 'account', where: "Name = 'a'" }, { objectApiName: 'Nope__c' }],
          roots: {
            query: { soql: 'SELECT Id FROM contact', objectApiName: 'contact', roots: {} },
            cap: 200,
          },
          excludedObjects: ['case'],
          objectSoqlFilters: { CONTACT: 'x' },
          fieldMappings: { account: { A__c: 'B__c' } },
        }),
        ['Account', 'Contact', 'Case'],
      ),
    ).toEqual({
      tables: [{ objectApiName: 'Account', where: "Name = 'a'" }, { objectApiName: 'Nope__c' }],
      roots: {
        query: { soql: 'SELECT Id FROM contact', objectApiName: 'Contact', roots: {} },
        cap: 200,
      },
      excludedObjects: ['Case'],
      objectSoqlFilters: { Contact: 'x' },
      fieldMappings: { Account: { A__c: 'B__c' } },
    });
  });

  it('gives a line that names nothing back as it was', () => {
    expect(withArgsSpelled(line(), ['Account'])).toEqual(line());
  });
});
