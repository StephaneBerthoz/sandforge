import { describe, expect, it } from 'vitest';
import { configObjects, matchKeyOfEntry, objectSetEntryOf } from './objectSetEntries';

describe('configObjects', () => {
  it('keeps the objects that name their object, and reads no list as none', () => {
    expect(
      configObjects({ objects: [{ objectApiName: 'Account' }, { operation: 'insert' }, null, 7] }),
    ).toEqual([{ objectApiName: 'Account' }]);
    expect(configObjects({ objects: 'Account' })).toEqual([]);
    expect(configObjects({})).toEqual([]);
  });
});

describe('a key of fields', () => {
  it('shows an object matched on fields with its fields, in the fields mode', () => {
    expect(
      objectSetEntryOf({
        objectApiName: 'PricebookEntry',
        operation: 'upsert',
        matchKey: ['Product2Id', 'Pricebook2Id', 'CurrencyIsoCode'],
      }),
    ).toMatchObject({
      externalIdField: '',
      keyMode: 'fields',
      matchKey: 'Product2Id, Pricebook2Id, CurrencyIsoCode',
    });
  });

  it('gives the fields of an update or an upsert in the fields mode, and none otherwise', () => {
    const row = objectSetEntryOf({ objectApiName: 'Product2', operation: 'upsert' });
    expect(
      matchKeyOfEntry({ ...row, keyMode: 'fields', matchKey: ' ProductCode, ,Family ' }),
    ).toEqual(['ProductCode', 'Family']);
    expect(matchKeyOfEntry({ ...row, keyMode: 'externalId', matchKey: 'ProductCode' })).toBe(
      undefined,
    );
    expect(
      matchKeyOfEntry({ ...row, operation: 'insert', keyMode: 'fields', matchKey: 'ProductCode' }),
    ).toBeUndefined();
    expect(matchKeyOfEntry({ ...row, keyMode: 'fields', matchKey: ' , ' })).toBeUndefined();
  });
});

describe('objectSetEntryOf', () => {
  it('shows an object with its operation, key, batch size and filter, a delete as one', () => {
    expect(
      objectSetEntryOf({
        objectApiName: 'Case',
        operation: 'delete',
        externalIdField: 'Legacy_Key__c',
        batchSize: 50,
        where: "Status = 'Closed'",
      }),
    ).toEqual({
      objectApiName: 'Case',
      operation: 'delete',
      externalIdField: 'Legacy_Key__c',
      batchSize: 50,
      where: "Status = 'Closed'",
    });
  });

  it('shows what an object does not say as the editor starts a row', () => {
    expect(objectSetEntryOf({ objectApiName: 'Account' })).toEqual({
      objectApiName: 'Account',
      operation: 'insert',
      externalIdField: '',
      batchSize: 200,
      where: '',
    });
  });
});
