import { describe, it, expect } from 'vitest';
import { lookupsStatement, namedIn, sourceLookupsOf, sourceRowsOver } from './sourceLookups.js';

describe('sourceLookupsOf', () => {
  it('names each lookup as the source does, and leaves out one the source does not hold', () => {
    const carried = [
      { field: 'Region__c', referenceTo: ['Region__c'] },
      { field: 'OwnerId', referenceTo: ['User', 'Group'] },
      { field: 'TargetOnly__c', referenceTo: ['Region__c'] },
    ];

    expect(
      sourceLookupsOf(
        {
          fieldMappings: [
            { sourceField: 'Zone__c', targetField: 'Region__c', type: 'rename' },
            { sourceField: 'Name', targetField: 'OwnerId', type: 'exclude' },
          ],
        },
        carried,
        [{ name: 'Id' }, { name: 'Zone__c' }, { name: 'ownerid' }],
      ),
    ).toEqual([
      { field: 'Zone__c', referenceTo: ['Region__c'] },
      { field: 'ownerid', referenceTo: ['User', 'Group'] },
    ]);
  });
});

describe('lookupsStatement', () => {
  it('reads the ids and the lookups alone, under the filter and the order of the object', () => {
    expect(
      lookupsStatement(
        { objectApiName: 'Site__c', where: "Name LIKE 'L%'", orderBy: 'Name DESC' },
        [{ field: 'Region__c', referenceTo: ['Region__c'] }],
      ),
    ).toBe("SELECT Id, Region__c FROM Site__c WHERE Name LIKE 'L%' ORDER BY Name DESC");
  });

  it('refuses a filter that does more than filter', () => {
    expect(() =>
      lookupsStatement({ objectApiName: 'Site__c', where: 'Name != null LIMIT 1' }, []),
    ).toThrow();
  });
});

describe('namedIn', () => {
  it('gives each id once, whatever its form, and nothing of the lookups at another object', () => {
    const found = namedIn(
      [
        { Region__c: 'a02SR0000000001AAA', OwnerId: '005SR0000000001AAA' },
        { Region__c: 'a02SR0000000001', OwnerId: null },
        { Region__c: 'not an id' },
      ],
      [
        { field: 'Region__c', referenceTo: ['Region__c'] },
        { field: 'OwnerId', referenceTo: ['User'] },
      ],
      'region__c',
    );

    expect([...found.keys()]).toEqual(['a02SR0000000001']);
  });
});

describe('sourceRowsOver', () => {
  it('follows the pages to the bound the run reads to', async () => {
    const asked: string[] = [];
    const read = sourceRowsOver(
      {
        query: async (soql) => {
          asked.push(soql);
          return { records: [{ Id: '1' }], done: false, totalSize: 3, nextRecordsUrl: '/next' };
        },
        queryMore: async () => ({ records: [{ Id: '2' }, { Id: '3' }], done: true, totalSize: 3 }),
      },
      2,
    );

    expect(await read('SELECT Id FROM Site__c')).toEqual([{ Id: '1' }, { Id: '2' }]);
    expect(asked).toEqual(['SELECT Id FROM Site__c']);
  });
});
